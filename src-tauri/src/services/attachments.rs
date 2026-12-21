//! Files the user attaches to a message. Claude Code cannot read outside the thread's
//! folder, so a picked file is copied into the app's own `attachments` folder (the only
//! extra folder the agent may touch) and handed around by id. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::models::AttachmentInfo;
use crate::services::workspace::new_id;

/// Files one message can carry.
pub const MAX_FILES: usize = 10;
const MAX_BYTES: u64 = 25 * 1024 * 1024;

/// An attached file as the agent sees it.
#[derive(Debug, Clone)]
pub struct Attachment {
    pub name: String,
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
                    name: name.clone(),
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

/// What the saved message shows for the files.
pub fn message_suffix(files: &[Attachment]) -> String {
    if files.is_empty() {
        return String::new();
    }
    let names: Vec<&str> = files.iter().map(|f| f.name.as_str()).collect();
    format!("\n\nAttached: {}", names.join(", "))
}
