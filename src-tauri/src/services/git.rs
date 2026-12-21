//! Git access through the `git` CLI with fixed arguments. Plain Rust, no Tauri types.
//! All commands run inside the project root and use `--relative` paths, so a
//! project that is a subfolder of a bigger repository only sees its own files.

use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::Command;

use crate::error::{AppError, AppResult};
use crate::models::{
    DiffHunk, DiffLine, DiffLineKind, FileChangeStatus, FileDiff, GitOverview,
};
use crate::services::files::{is_binary, resolve_existing, validate_relative};

/// Git's well-known empty tree, used as the base when a repo has no commits yet.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_LINES_PER_FILE: usize = 4000;
const MAX_UNTRACKED_FILES: usize = 300;
const MAX_UNTRACKED_BYTES: u64 = 512 * 1024;

fn git(root: &Path, args: &[&str]) -> AppResult<String> {
    let output = Command::new("git")
        .args(["-c", "core.quotePath=false", "-c", "color.ui=never"])
        .args(args)
        .current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                AppError::Git("git is not installed".into())
            } else {
                AppError::Io(e)
            }
        })?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if stderr.contains("not a git repository") {
        return Err(AppError::NotGitRepo);
    }
    Err(AppError::Git(if stderr.is_empty() {
        format!("git {} failed", args.first().unwrap_or(&""))
    } else {
        stderr
    }))
}

fn ensure_repo(root: &Path) -> AppResult<()> {
    git(root, &["rev-parse", "--is-inside-work-tree"]).map(|_| ())
}

fn has_head(root: &Path) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok()
}

pub fn overview(root: &Path) -> AppResult<GitOverview> {
    ensure_repo(root)?;
    let branch = git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let head_short = git(root, &["rev-parse", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string());
    let branches = git(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "refs/heads",
        ],
    )?
    .lines()
    .map(str::to_string)
    .filter(|s| !s.is_empty())
    .collect();
    Ok(GitOverview {
        branch,
        branches,
        head_short,
    })
}

fn validate_branch_name(root: &Path, name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('-') || name.len() > 200 {
        return Err(AppError::InvalidInput("Invalid branch name".into()));
    }
    git(root, &["check-ref-format", "--branch", name])
        .map_err(|_| AppError::InvalidInput(format!("\"{name}\" is not a valid branch name")))?;
    Ok(name.to_string())
}

pub fn switch_branch(root: &Path, name: &str) -> AppResult<()> {
    ensure_repo(root)?;
    let name = validate_branch_name(root, name)?;
    git(root, &["switch", &name]).map(|_| ())
}

pub fn create_branch(root: &Path, name: &str) -> AppResult<()> {
    ensure_repo(root)?;
    let name = validate_branch_name(root, name)?;
    git(root, &["switch", "-c", &name]).map(|_| ())
}

/// Every change in the working tree against HEAD: staged, unstaged and untracked.
pub fn diff(root: &Path) -> AppResult<Vec<FileDiff>> {
    ensure_repo(root)?;
    let base = if has_head(root) { "HEAD" } else { EMPTY_TREE };
    let raw = git(
        root,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--relative",
            "-M",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            base,
        ],
    )?;
    let mut files = parse_unified_diff(&raw);

    let untracked = git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for rel in untracked
        .split('\0')
        .filter(|s| !s.is_empty())
        .take(MAX_UNTRACKED_FILES)
    {
        files.push(untracked_diff(root, rel));
    }
    Ok(files)
}

fn untracked_diff(root: &Path, rel: &str) -> FileDiff {
    let mut file = FileDiff {
        path: rel.to_string(),
        old_path: None,
        status: FileChangeStatus::Untracked,
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        hunks: Vec::new(),
    };
    let Ok(full) = resolve_existing(root, rel) else {
        return file;
    };
    let Ok(handle) = fs::File::open(&full) else {
        return file;
    };
    let size = handle.metadata().map(|m| m.len()).unwrap_or(0);
    let mut bytes = Vec::new();
    if handle
        .take(MAX_UNTRACKED_BYTES)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return file;
    }
    if is_binary(&bytes) {
        file.binary = true;
        return file;
    }
    file.truncated = size > MAX_UNTRACKED_BYTES;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = Vec::new();
    for (i, line) in text.lines().enumerate() {
        file.additions += 1;
        if lines.len() < MAX_LINES_PER_FILE {
            lines.push(DiffLine {
                kind: DiffLineKind::Add,
                old_line: None,
                new_line: Some(i as u32 + 1),
                text: line.to_string(),
            });
        } else {
            file.truncated = true;
        }
    }
    if !lines.is_empty() {
        file.hunks.push(DiffHunk {
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: file.additions,
            lines,
        });
    }
    file
}

/// Discards every change to one file: restores it from HEAD, unstages a new
/// file, or deletes an untracked one.
pub fn discard_file(root: &Path, rel: &str) -> AppResult<()> {
    ensure_repo(root)?;
    let clean = validate_relative(rel)?;
    let spec = clean
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    if spec.is_empty() {
        return Err(AppError::InvalidInput("Invalid path".into()));
    }

    let in_head = has_head(root) && git(root, &["cat-file", "-e", &format!("HEAD:./{spec}")]).is_ok();
    if in_head {
        return git(
            root,
            &["restore", "--source=HEAD", "--staged", "--worktree", "--", &spec],
        )
        .map(|_| ());
    }
    let in_index = git(root, &["ls-files", "--error-unmatch", "--", &spec]).is_ok();
    if in_index {
        return git(root, &["rm", "-f", "-q", "--", &spec]).map(|_| ());
    }
    let full = resolve_existing(root, &spec)?;
    if !full.is_file() {
        return Err(AppError::InvalidInput("Only files can be discarded".into()));
    }
    fs::remove_file(full)?;
    Ok(())
}

// ---------- Unified diff parser ----------

struct OpenHunk {
    old_left: u32,
    new_left: u32,
    old_no: u32,
    new_no: u32,
}

fn new_file_diff(path: String) -> FileDiff {
    FileDiff {
        path,
        old_path: None,
        status: FileChangeStatus::Modified,
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        hunks: Vec::new(),
    }
}

/// `@@ -12,7 +12,9 @@ fn x()` into (old_start, old_lines, new_start, new_lines).
fn parse_hunk_header(line: &str) -> Option<(u32, u32, u32, u32)> {
    let mut parts = line.split_whitespace().skip(1);
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let range = |s: &str| -> Option<(u32, u32)> {
        match s.split_once(',') {
            Some((start, len)) => Some((start.parse().ok()?, len.parse().ok()?)),
            None => Some((s.parse().ok()?, 1)),
        }
    };
    let (old_start, old_lines) = range(old)?;
    let (new_start, new_lines) = range(new)?;
    Some((old_start, old_lines, new_start, new_lines))
}

pub fn parse_unified_diff(raw: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = Vec::new();
    let mut current: Option<FileDiff> = None;
    let mut hunk: Option<OpenHunk> = None;
    let mut rendered_lines = 0usize;

    for line in raw.lines() {
        // Inside a hunk, the remaining line counts say what is content.
        if let (Some(open), Some(file)) = (hunk.as_mut(), current.as_mut()) {
            if open.old_left > 0 || open.new_left > 0 {
                if line.starts_with('\\') {
                    continue; // "\ No newline at end of file"
                }
                let (kind, text) = match line.as_bytes().first() {
                    Some(b'+') => (DiffLineKind::Add, &line[1..]),
                    Some(b'-') => (DiffLineKind::Remove, &line[1..]),
                    Some(b' ') => (DiffLineKind::Context, &line[1..]),
                    None => (DiffLineKind::Context, ""),
                    _ => (DiffLineKind::Context, line),
                };
                let (old_line, new_line) = match kind {
                    DiffLineKind::Add => {
                        file.additions += 1;
                        open.new_left = open.new_left.saturating_sub(1);
                        open.new_no += 1;
                        (None, Some(open.new_no - 1))
                    }
                    DiffLineKind::Remove => {
                        file.deletions += 1;
                        open.old_left = open.old_left.saturating_sub(1);
                        open.old_no += 1;
                        (Some(open.old_no - 1), None)
                    }
                    DiffLineKind::Context => {
                        open.old_left = open.old_left.saturating_sub(1);
                        open.new_left = open.new_left.saturating_sub(1);
                        open.old_no += 1;
                        open.new_no += 1;
                        (Some(open.old_no - 1), Some(open.new_no - 1))
                    }
                };
                if rendered_lines < MAX_LINES_PER_FILE {
                    if let Some(h) = file.hunks.last_mut() {
                        h.lines.push(DiffLine {
                            kind,
                            old_line,
                            new_line,
                            text: text.to_string(),
                        });
                    }
                    rendered_lines += 1;
                } else {
                    file.truncated = true;
                }
                continue;
            }
            hunk = None;
        }

        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(done) = current.take() {
                files.push(done);
            }
            hunk = None;
            rendered_lines = 0;
            let path = rest
                .strip_prefix("a/")
                .and_then(|r| r.split_once(" b/").map(|(_, b)| b.to_string()))
                .unwrap_or_else(|| rest.to_string());
            current = Some(new_file_diff(path));
            continue;
        }

        let Some(file) = current.as_mut() else {
            continue;
        };

        if line.starts_with("@@ ") {
            if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(line) {
                file.hunks.push(DiffHunk {
                    old_start,
                    old_lines,
                    new_start,
                    new_lines,
                    lines: Vec::new(),
                });
                hunk = Some(OpenHunk {
                    old_left: old_lines,
                    new_left: new_lines,
                    old_no: old_start,
                    new_no: new_start,
                });
            }
        } else if line.starts_with("new file mode") {
            file.status = FileChangeStatus::Added;
        } else if line.starts_with("deleted file mode") {
            file.status = FileChangeStatus::Deleted;
        } else if let Some(from) = line.strip_prefix("rename from ") {
            file.old_path = Some(from.to_string());
            file.status = FileChangeStatus::Renamed;
        } else if let Some(to) = line.strip_prefix("rename to ") {
            file.path = to.to_string();
            file.status = FileChangeStatus::Renamed;
        } else if line.starts_with("Binary files ") {
            file.binary = true;
        } else if let Some(path) = line.strip_prefix("+++ b/") {
            file.path = path.to_string();
        } else if let Some(path) = line.strip_prefix("--- a/") {
            if file.status == FileChangeStatus::Deleted {
                file.path = path.to_string();
            }
        }
    }
    if let Some(done) = current.take() {
        files.push(done);
    }
    files
}
