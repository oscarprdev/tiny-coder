//! Read-only file access inside a project root. Every path from the webview is
//! relative and is checked to stay inside the root.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::models::{DirEntry, FileContent};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_DIR_ENTRIES: usize = 2000;
const HIDDEN_NAMES: &[&str] = &[".git", ".DS_Store"];

/// Validates a relative, `/`-separated path: no absolute paths, no `..`.
pub fn validate_relative(rel: &str) -> AppResult<PathBuf> {
    let rel = rel.trim_start_matches("./");
    let path = Path::new(rel);
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            _ => return Err(AppError::InvalidInput("Invalid path".into())),
        }
    }
    Ok(clean)
}

/// Joins `rel` onto `root` and makes sure the result, after resolving symlinks,
/// is still inside `root`. The target must exist.
pub fn resolve_existing(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let clean = validate_relative(rel)?;
    let root = root.canonicalize()?;
    let full = root
        .join(&clean)
        .canonicalize()
        .map_err(|_| AppError::NotFound("File not found".into()))?;
    if !full.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    Ok(full)
}

fn to_rel_string(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn list_dir(root: &Path, rel: &str) -> AppResult<Vec<DirEntry>> {
    let dir = resolve_existing(root, rel)?;
    if !dir.is_dir() {
        return Err(AppError::InvalidInput("Not a folder".into()));
    }
    let root = root.canonicalize()?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten().take(MAX_DIR_ENTRIES) {
        let name = entry.file_name().to_string_lossy().to_string();
        if HIDDEN_NAMES.contains(&name.as_str()) {
            continue;
        }
        // Follow symlinks for the folder check so linked folders expand.
        let is_dir = fs::metadata(entry.path()).map(|m| m.is_dir()).unwrap_or(false);
        entries.push(DirEntry {
            path: to_rel_string(&root, &dir.join(&name)),
            name,
            is_dir,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

pub fn read_file(root: &Path, rel: &str) -> AppResult<FileContent> {
    let full = resolve_existing(root, rel)?;
    let meta = fs::metadata(&full)?;
    if !meta.is_file() {
        return Err(AppError::InvalidInput("Not a file".into()));
    }
    let mut bytes = Vec::new();
    fs::File::open(&full)?
        .take(MAX_FILE_BYTES)
        .read_to_end(&mut bytes)?;
    let binary = is_binary(&bytes);
    let root = root.canonicalize()?;
    Ok(FileContent {
        path: to_rel_string(&root, &full),
        content: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        },
        size: meta.len(),
        binary,
        truncated: meta.len() > MAX_FILE_BYTES,
    })
}

pub fn is_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|b| *b == 0)
}
