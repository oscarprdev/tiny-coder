//! Read-only file access inside a project root. Every path from the webview is
//! relative and is checked to stay inside the root.

use std::fs;
use std::io::{Read, Write};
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
        // The listing already says what each entry is; only links are followed, so linked folders expand.
        let is_dir = match entry.file_type() {
            Ok(kind) if kind.is_symlink() => {
                fs::metadata(entry.path()).is_ok_and(|m| m.is_dir())
            }
            Ok(kind) => kind.is_dir(),
            Err(_) => false,
        };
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

/// Writes content to a file, creating it if it doesn't exist.
/// The parent directory must exist.
pub fn write_file(root: &Path, rel: &str, content: &str) -> AppResult<()> {
    let clean = validate_relative(rel)?;
    if clean.components().count() == 0 {
        return Err(AppError::InvalidInput("Cannot write to root".into()));
    }
    let root = root.canonicalize()?;
    let full = root.join(&clean);
    if !full.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    let parent = full.parent().ok_or_else(|| AppError::InvalidInput("No parent".into()))?;
    if !parent.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if !parent.exists() {
        return Err(AppError::InvalidInput("Parent folder does not exist".into()));
    }
    // A symlink inside the project must not lead the write outside of it.
    if full.exists() {
        let resolved = full.canonicalize()?;
        if !resolved.starts_with(&root) || !resolved.is_file() {
            return Err(AppError::InvalidInput("Path is outside the project".into()));
        }
    }
    fs::File::create(&full)?.write_all(content.as_bytes())?;
    Ok(())
}

/// Creates a new file. The parent directory must exist.
/// Returns an error if the file already exists.
pub fn create_file(root: &Path, rel: &str) -> AppResult<()> {
    let clean = validate_relative(rel)?;
    if clean.components().count() == 0 {
        return Err(AppError::InvalidInput("Invalid file path".into()));
    }
    let root = root.canonicalize()?;
    let full = root.join(&clean);
    if !full.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if full.exists() {
        return Err(AppError::InvalidInput("File already exists".into()));
    }
    let parent = full.parent().ok_or_else(|| AppError::InvalidInput("No parent".into()))?;
    if !parent.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if !parent.exists() {
        return Err(AppError::InvalidInput("Parent folder does not exist".into()));
    }
    fs::File::create(&full)?;
    Ok(())
}

/// Creates a new folder. The parent directory must exist.
pub fn create_folder(root: &Path, rel: &str) -> AppResult<()> {
    let clean = validate_relative(rel)?;
    if clean.components().count() == 0 {
        return Err(AppError::InvalidInput("Invalid folder path".into()));
    }
    let root = root.canonicalize()?;
    let full = root.join(&clean);
    if !full.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if full.exists() {
        return Err(AppError::InvalidInput("Folder already exists".into()));
    }
    let parent = full.parent().ok_or_else(|| AppError::InvalidInput("No parent".into()))?;
    if !parent.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if !parent.exists() {
        return Err(AppError::InvalidInput("Parent folder does not exist".into()));
    }
    fs::create_dir(&full)?;
    Ok(())
}

/// Renames or moves a file or folder. The destination parent must exist.
/// If destination already exists, returns an error.
pub fn rename_path(root: &Path, from: &str, to: &str) -> AppResult<()> {
    let clean_from = validate_relative(from)?;
    let clean_to = validate_relative(to)?;
    if clean_from.components().count() == 0 || clean_to.components().count() == 0 {
        return Err(AppError::InvalidInput("Invalid path".into()));
    }
    let root = root.canonicalize()?;
    let full_from = root.join(&clean_from);
    let full_to = root.join(&clean_to);
    if !full_from.starts_with(&root) || !full_to.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    if !full_from.exists() {
        return Err(AppError::NotFound("Source not found".into()));
    }
    if full_to.exists() {
        return Err(AppError::InvalidInput("Destination already exists".into()));
    }
    let parent_to = full_to.parent().ok_or_else(|| AppError::InvalidInput("No parent".into()))?;
    if !parent_to.starts_with(&root) || !parent_to.exists() {
        return Err(AppError::InvalidInput("Destination parent does not exist".into()));
    }
    fs::rename(&full_from, &full_to)?;
    Ok(())
}

/// Deletes a file or a folder with everything in it. A symlink is removed, never followed.
pub fn delete_path(root: &Path, rel: &str) -> AppResult<()> {
    let clean = validate_relative(rel)?;
    if clean.components().count() == 0 {
        return Err(AppError::InvalidInput("Cannot delete root".into()));
    }
    let root = root.canonicalize()?;
    let full = root.join(&clean);
    if !full.starts_with(&root) {
        return Err(AppError::InvalidInput("Path is outside the project".into()));
    }
    let kind = fs::symlink_metadata(&full)
        .map_err(|_| AppError::NotFound("File or folder not found".into()))?
        .file_type();
    if kind.is_dir() {
        fs::remove_dir_all(&full)?;
    } else {
        fs::remove_file(&full)?;
    }
    Ok(())
}
