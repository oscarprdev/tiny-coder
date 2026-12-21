//! Files the user attaches to a message. Claude Code cannot read outside the thread's
//! folder, so a picked file is copied into the app's own `attachments` folder (the only
//! extra folder the agent may touch) and handed around by id. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::models::{AttachmentInfo, AttachmentPreview};
use crate::services::workspace::new_id;

/// Files one message can carry.
pub const MAX_FILES: usize = 10;
const MAX_BYTES: u64 = 25 * 1024 * 1024;

/// An attached file as the agent sees it.
#[derive(Debug, Clone)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The copy inside the attachments folder.
    pub path: PathBuf,
}

pub struct AttachmentStore {
    dir: PathBuf,
    files: Mutex<HashMap<String, Attachment>>,
}

impl AttachmentStore {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            files: Mutex::new(HashMap::new()),
        }
    }

    /// The folder holding every copy; the agent is allowed to read it.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Copies each source file in and returns what the UI shows for it. Fails, copying
    /// nothing, when a source is not a regular file or is over the size limit.
    pub fn add(&self, sources: &[PathBuf]) -> AppResult<Vec<AttachmentInfo>> {
        let mut checked = Vec::new();
        for source in sources {
            let name = source
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .ok_or_else(|| AppError::InvalidInput("Pick a file".into()))?;
            let meta = fs::metadata(source)
                .map_err(|_| AppError::InvalidInput(format!("Can't read {name}")))?;
            if !meta.is_file() {
                return Err(AppError::InvalidInput(format!("{name} is not a file")));
            }
            if meta.len() > MAX_BYTES {
                return Err(AppError::InvalidInput(format!(
                    "{name} is over {} MB",
                    MAX_BYTES / (1024 * 1024)
                )));
            }
            checked.push((source, name, meta.len()));
        }

        let mut added = Vec::new();
        let mut files = self.lock()?;
        for (source, name, size) in checked {
            let id = new_id();
            let folder = self.dir.join(&id);
            fs::create_dir_all(&folder)?;
            let path = folder.join(&name);
            fs::copy(source, &path)?;
            files.insert(
                id.clone(),
                Attachment {
                    id: id.clone(),
                    name: name.clone(),
                    size,
                    path,
                },
            );
            added.push(AttachmentInfo { id, name, size });
        }
        Ok(added)
    }

    /// The files behind these ids, in order. Fails on an unknown id or too many files.
    pub fn resolve(&self, ids: &[String]) -> AppResult<Vec<Attachment>> {
        if ids.len() > MAX_FILES {
            return Err(AppError::InvalidInput(format!(
                "Attach at most {MAX_FILES} files"
            )));
        }
        let files = self.lock()?;
        ids.iter()
            .map(|id| {
                files.get(id).cloned().ok_or_else(|| {
                    AppError::InvalidInput("An attached file is gone. Add it again".into())
                })
            })
            .collect()
    }

    /// What a card shows for the copy with this id, read from disk so it works after a restart.
    /// The id must be one this store handed out (a single path segment); anything else, and a
    /// copy that is gone, is `Missing`. The webview never sees a path.
    pub fn preview(&self, id: &str) -> AttachmentPreview {
        if id.is_empty() || id.contains(['/', '\\', '.']) {
            return AttachmentPreview::Missing;
        }
        let Ok(entries) = fs::read_dir(self.dir.join(id)) else {
            return AttachmentPreview::Missing;
        };
        let Some(path) = entries
            .flatten()
            .map(|e| e.path())
            .find(|p| p.is_file())
        else {
            return AttachmentPreview::Missing;
        };
        preview_file(&path)
    }

    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, HashMap<String, Attachment>>> {
        self.files
            .lock()
            .map_err(|_| AppError::internal("attachments state poisoned"))
    }
}

/// What the agent is told about the files: one line each, with the path it can read.
pub fn prompt_suffix(files: &[Attachment]) -> String {
    if files.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = files
        .iter()
        .map(|f| format!("- {} ({})", f.path.display(), f.name))
        .collect();
    format!(
        "\n\nAttached files, read them as needed:\n{}",
        lines.join("\n")
    )
}

/// What the saved message keeps of the files: ids and names, for the cards in the history.
pub fn infos(files: &[Attachment]) -> Vec<AttachmentInfo> {
    files
        .iter()
        .map(|f| AttachmentInfo {
            id: f.id.clone(),
            name: f.name.clone(),
            size: f.size,
        })
        .collect()
}

/// Images over this are shown as a file type icon instead of being sent over IPC.
const IMAGE_PREVIEW_MAX: u64 = 4 * 1024 * 1024;
/// How much of a text file is read, and how many of its lines the card shows.
const TEXT_READ_MAX: u64 = 4 * 1024;
const TEXT_LINES: usize = 6;
const TEXT_LINE_CHARS: usize = 120;

fn image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn preview_file(path: &Path) -> AttachmentPreview {
    let Ok(meta) = fs::metadata(path) else {
        return AttachmentPreview::Missing;
    };
    if let Some(mime) = image_mime(path) {
        if meta.len() > IMAGE_PREVIEW_MAX {
            return AttachmentPreview::Other;
        }
        return match fs::read(path) {
            Ok(bytes) => AttachmentPreview::Image {
                data_url: format!("data:{mime};base64,{}", base64(&bytes)),
            },
            Err(_) => AttachmentPreview::Missing,
        };
    }
    let mut bytes = Vec::new();
    let Ok(file) = fs::File::open(path) else {
        return AttachmentPreview::Missing;
    };
    if file.take(TEXT_READ_MAX).read_to_end(&mut bytes).is_err() {
        return AttachmentPreview::Missing;
    }
    if bytes.contains(&0) {
        return AttachmentPreview::Other;
    }
    // The read may end inside a character: keep the valid part.
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(e) if e.error_len().is_none() => std::str::from_utf8(&bytes[..e.valid_up_to()]).unwrap_or_default(),
        Err(_) => return AttachmentPreview::Other,
    };
    let excerpt: Vec<String> = text
        .lines()
        .take(TEXT_LINES)
        .map(|l| l.chars().take(TEXT_LINE_CHARS).collect())
        .collect();
    if excerpt.iter().all(|l: &String| l.trim().is_empty()) {
        return AttachmentPreview::Other;
    }
    AttachmentPreview::Text {
        excerpt: excerpt.join("\n"),
    }
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |acc, (i, b)| acc | (*b as u32) << (16 - 8 * i));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(TABLE[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("tiny-coder-attach-{}", new_id()));
            fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Puts a file where `add` would have copied it, so a preview works without the in-memory map.
    fn stored(dir: &TempDir, id: &str, name: &str, bytes: &[u8]) {
        let folder = dir.0.join(id);
        fs::create_dir_all(&folder).expect("folder");
        fs::write(folder.join(name), bytes).expect("file");
    }

    #[test]
    fn images_become_data_urls() {
        let dir = TempDir::new();
        stored(&dir, "a", "pic.PNG", b"abcd");
        let store = AttachmentStore::new(dir.0.clone());
        assert_eq!(
            store.preview("a"),
            AttachmentPreview::Image { data_url: "data:image/png;base64,YWJjZA==".into() }
        );
    }

    #[test]
    fn text_shows_its_first_lines_only() {
        let dir = TempDir::new();
        let body: String = (1..=20).map(|n| format!("line {n}\n")).collect();
        stored(&dir, "t", "notes.rs", body.as_bytes());
        let store = AttachmentStore::new(dir.0.clone());
        let AttachmentPreview::Text { excerpt } = store.preview("t") else {
            panic!("expected a text preview");
        };
        assert_eq!(excerpt.lines().count(), TEXT_LINES);
        assert!(excerpt.starts_with("line 1\nline 2"));
    }

    #[test]
    fn binary_and_empty_files_are_other() {
        let dir = TempDir::new();
        stored(&dir, "b", "data.bin", &[0, 1, 2, 255]);
        stored(&dir, "e", "empty.txt", b"");
        let store = AttachmentStore::new(dir.0.clone());
        assert_eq!(store.preview("b"), AttachmentPreview::Other);
        assert_eq!(store.preview("e"), AttachmentPreview::Other);
    }

    #[test]
    fn a_gone_or_foreign_id_is_missing() {
        let dir = TempDir::new();
        fs::create_dir_all(dir.0.join("empty-folder")).expect("folder");
        let store = AttachmentStore::new(dir.0.clone());
        assert_eq!(store.preview("nowhere"), AttachmentPreview::Missing);
        assert_eq!(store.preview("empty-folder"), AttachmentPreview::Missing);
        assert_eq!(store.preview("../etc"), AttachmentPreview::Missing);
        assert_eq!(store.preview(""), AttachmentPreview::Missing);
    }

    #[test]
    fn base64_pads_like_the_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
    }
}
