//! Git access through the `git` CLI with fixed arguments. Plain Rust, no Tauri types.
//! All commands run inside the project root and use `--relative` paths, so a
//! project that is a subfolder of a bigger repository only sees its own files.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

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
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);

fn command(root: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.args(["-c", "core.quotePath=false", "-c", "color.ui=never"])
        .args(args)
        .current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C");
    cmd
}

fn git(root: &Path, args: &[&str]) -> AppResult<String> {
    run(command(root, args), args)
}

/// Makes ssh fail fast instead of waiting on a prompt or a dead host, unless the repo sets its own ssh command.
fn batch_ssh(root: &Path, cmd: &mut Command) {
    if git(root, &["config", "--get", "core.sshCommand"]).is_err() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=5");
    }
}

/// `git` for commands that talk to the remote. They can take a while, so there is no timeout.
fn git_remote(root: &Path, args: &[&str]) -> AppResult<String> {
    let mut cmd = command(root, args);
    batch_ssh(root, &mut cmd);
    run(cmd, args)
}

fn run(mut cmd: Command, args: &[&str]) -> AppResult<String> {
    let output = cmd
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

fn ref_exists(root: &Path, full_name: &str) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", full_name]).is_ok()
}

/// The checked-out branch, `None` when HEAD is detached.
fn head_branch(root: &Path) -> Option<String> {
    git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// The URL of the `origin` remote, `None` without one.
pub fn origin_url(root: &Path) -> Option<String> {
    git(root, &["remote", "get-url", "origin"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn overview(root: &Path) -> AppResult<GitOverview> {
    ensure_repo(root)?;
    let branch = head_branch(root);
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
    let has_upstream = branch.is_some() && ref_exists(root, "@{upstream}");
    Ok(GitOverview {
        branch,
        branches,
        head_short,
        default_branch: default_branch(root),
        ahead: ahead_count(root, has_upstream),
        has_upstream,
    })
}

/// Commits on HEAD that are not pushed: past the upstream, or past the default branch
/// when the branch has no upstream yet. 0 without an `origin` remote to push to.
fn ahead_count(root: &Path, has_upstream: bool) -> u32 {
    if !has_head(root) {
        return 0;
    }
    let from = if has_upstream {
        "@{upstream}".to_string()
    } else {
        if git(root, &["remote", "get-url", "origin"]).is_err() {
            return 0;
        }
        let Some(default) = default_branch(root) else {
            return 0;
        };
        let remote = format!("origin/{default}");
        if ref_exists(root, &format!("refs/remotes/{remote}")) {
            remote
        } else {
            default
        }
    };
    git(root, &["rev-list", "--count", &format!("{from}..HEAD")])
        .ok()
        .and_then(|n| n.trim().parse().ok())
        .unwrap_or(0)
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

// ---------- Branch actions ----------

/// Commit, pull, push and rebase act on HEAD, so the branch the UI asked for must be checked out.
fn require_head(root: &Path, branch: &str) -> AppResult<()> {
    if head_branch(root).as_deref() == Some(branch) {
        return Ok(());
    }
    Err(AppError::InvalidInput(format!(
        "“{branch}” is not checked out. Switch to it first"
    )))
}

/// Stages everything under `root` and commits it.
pub fn commit(root: &Path, branch: &str, message: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let message = message.trim();
    if message.is_empty() {
        return Err(AppError::InvalidInput("Write a commit message".into()));
    }
    if git(root, &["status", "--porcelain", "--", "."])?.trim().is_empty() {
        return Err(AppError::InvalidInput("Nothing to commit".into()));
    }
    git(root, &["add", "-A", "--", "."])?;
    git(root, &["commit", "-m", message]).map(|_| ())
}

/// Fast-forward only: it never creates a merge commit or rewrites history.
pub fn pull(root: &Path, branch: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    git_remote(root, &["pull", "--ff-only"]).map(|_| ())
}

/// Pushes to the branch's upstream, or to `origin/<branch>` when it has none yet.
pub fn push(root: &Path, branch: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let upstream = format!("{branch}@{{upstream}}");
    if git(root, &["rev-parse", "--verify", "--quiet", &upstream]).is_ok() {
        return git_remote(root, &["push"]).map(|_| ());
    }
    if git(root, &["remote", "get-url", "origin"]).is_err() {
        return Err(AppError::Git("This repo has no origin remote to push to".into()));
    }
    git_remote(root, &["push", "-u", "origin", branch]).map(|_| ())
}

/// Rebases the checked-out branch onto `onto` (refreshing it first when it is an
/// `origin/` branch). A rebase that stops on conflicts is aborted, so the
/// checkout is never left half-rebased.
pub fn rebase(root: &Path, branch: &str, onto: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let onto = onto.trim();
    if onto.is_empty() || onto.starts_with('-') || onto.len() > 200 {
        return Err(AppError::InvalidInput("Invalid rebase target".into()));
    }
    if let Some(remote_branch) = onto.strip_prefix("origin/") {
        fetch_branch(root, remote_branch);
    }
    let commit_ref = format!("{onto}^{{commit}}");
    if git(root, &["rev-parse", "--verify", "--quiet", &commit_ref]).is_err() {
        return Err(AppError::InvalidInput(format!("“{onto}” was not found")));
    }
    match git(root, &["rebase", onto]) {
        Ok(_) => Ok(()),
        Err(AppError::Git(message)) => {
            let aborted = git(root, &["rebase", "--abort"]).is_ok();
            Err(AppError::Git(if aborted {
                format!("{message}\nThe rebase was aborted. Nothing changed.")
            } else {
                message
            }))
        }
        Err(other) => Err(other),
    }
}

/// Renames a local branch and returns its new, trimmed name.
pub fn rename_branch(root: &Path, from: &str, to: &str) -> AppResult<String> {
    ensure_repo(root)?;
    let from = validate_branch_name(root, from)?;
    let to = validate_branch_name(root, to)?;
    if from == to {
        return Err(AppError::InvalidInput("That is already its name".into()));
    }
    if !ref_exists(root, &format!("refs/heads/{from}")) {
        return Err(AppError::NotFound("Branch not found".into()));
    }
    git(root, &["branch", "-m", &from, &to])?;
    Ok(to)
}

/// Deletes a local branch. Without `force`, git refuses a branch with unmerged
/// commits, which comes back as `NeedsForce`. A branch that is already gone is fine.
pub fn delete_branch(root: &Path, branch: &str, force: bool) -> AppResult<()> {
    ensure_repo(root)?;
    let branch = validate_branch_name(root, branch)?;
    if !ref_exists(root, &format!("refs/heads/{branch}")) {
        return Ok(());
    }
    let flag = if force { "-D" } else { "-d" };
    git(root, &["branch", flag, &branch])
        .map(|_| ())
        .map_err(|e| match e {
            AppError::Git(m) if !force && m.contains("not fully merged") => AppError::NeedsForce(m),
            other => other,
        })
}

// ---------- Thread branches and worktrees ----------

/// Origin's default branch, else `main`, else `master`.
fn default_branch(root: &Path) -> Option<String> {
    let from_origin = git(
        root,
        &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok()
    .and_then(|s| s.trim().strip_prefix("origin/").map(str::to_string))
    .filter(|s| !s.is_empty());
    from_origin.or_else(|| {
        ["main", "master"]
            .into_iter()
            .find(|b| {
                ref_exists(root, &format!("refs/heads/{b}"))
                    || ref_exists(root, &format!("refs/remotes/origin/{b}"))
            })
            .map(str::to_string)
    })
}

/// Best-effort `git fetch origin <branch>`: never prompts, gives up after a few seconds.
fn fetch_branch(root: &Path, branch: &str) -> bool {
    if git(root, &["remote", "get-url", "origin"]).is_err() {
        return false;
    }
    let mut cmd = command(root, &["fetch", "--quiet", "origin", branch]);
    batch_ssh(root, &mut cmd);
    let Ok(mut child) = cmd.stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
        return false;
    };
    let deadline = Instant::now() + FETCH_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// What a new worktree branch starts from: `origin/<default>` once refreshed, else the
/// local default branch, else the current commit when the repo has no main or master.
fn base_ref(root: &Path) -> String {
    let Some(default) = default_branch(root) else {
        return "HEAD".to_string();
    };
    let remote = format!("origin/{default}");
    let remote_ref = format!("refs/remotes/{remote}");
    if fetch_branch(root, &default) && ref_exists(root, &remote_ref) {
        return remote;
    }
    if ref_exists(root, &format!("refs/heads/{default}")) {
        return default;
    }
    if ref_exists(root, &remote_ref) {
        return remote;
    }
    "HEAD".to_string()
}

/// Folder name for a branch: `feat/login` becomes `feat-login`.
fn folder_name(branch: &str) -> AppResult<String> {
    let name: String = branch
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '-' })
        .collect();
    let name = name.trim_matches(['-', '.']);
    if name.is_empty() {
        return Err(AppError::InvalidInput("Invalid branch name".into()));
    }
    Ok(name.to_string())
}

/// Adds a worktree for `branch` under `dir` and returns its canonical path. An
/// existing branch is checked out; otherwise it is created off the default branch.
pub fn add_worktree(root: &Path, dir: &Path, branch: &str) -> AppResult<PathBuf> {
    ensure_repo(root)?;
    let branch = validate_branch_name(root, branch)?;
    let folder = dir.join(folder_name(&branch)?);
    if folder.exists() {
        return Err(AppError::InvalidInput(format!(
            "A worktree folder for “{branch}” already exists"
        )));
    }
    fs::create_dir_all(dir)?;
    let path = folder.to_string_lossy().to_string();
    if ref_exists(root, &format!("refs/heads/{branch}")) {
        git(root, &["worktree", "add", &path, &branch])?;
    } else {
        if !has_head(root) {
            return Err(AppError::InvalidInput(
                "Make a first commit before adding a worktree".into(),
            ));
        }
        let base = base_ref(root);
        git(
            root,
            &["worktree", "add", "--no-track", "-b", &branch, &path, &base],
        )?;
    }
    Ok(folder.canonicalize()?)
}

/// Removes a worktree. Without `force`, git refuses when it has uncommitted or
/// untracked files, which comes back as `NeedsForce`.
pub fn remove_worktree(root: &Path, path: &Path, force: bool) -> AppResult<()> {
    ensure_repo(root)?;
    if !path.exists() {
        return git(root, &["worktree", "prune"]).map(|_| ());
    }
    let path = path.to_string_lossy();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", &*path]);
    git(root, &args).map(|_| ()).map_err(|e| match e {
        AppError::Git(m) if !force && m.contains("--force") => AppError::NeedsForce(m),
        other => other,
    })
}

/// The commit the Changes view compares against: where HEAD left the default branch
/// (`origin/<default>` when it exists, else the local one). On the default branch that is
/// HEAD itself, or an older commit when it has unpushed work. HEAD when there is no default
/// branch to compare with.
fn diff_base(root: &Path) -> String {
    let Some(default) = default_branch(root) else {
        return "HEAD".to_string();
    };
    let candidates = [
        (
            format!("refs/remotes/origin/{default}"),
            format!("origin/{default}"),
        ),
        (format!("refs/heads/{default}"), default),
    ];
    for (full, short) in candidates {
        if !ref_exists(root, &full) {
            continue;
        }
        if let Ok(out) = git(root, &["merge-base", "HEAD", &short]) {
            let sha = out.trim();
            if !sha.is_empty() {
                return sha.to_string();
            }
        }
    }
    "HEAD".to_string()
}

/// Everything this checkout changed against the default branch: the branch's commits plus
/// staged, unstaged and untracked work.
pub fn diff(root: &Path) -> AppResult<Vec<FileDiff>> {
    ensure_repo(root)?;
    let base = if has_head(root) {
        diff_base(root)
    } else {
        EMPTY_TREE.to_string()
    };
    diff_since(root, &base)
}

/// Only the work no commit holds yet: staged, unstaged and untracked changes.
pub fn working_diff(root: &Path) -> AppResult<Vec<FileDiff>> {
    ensure_repo(root)?;
    let base = if has_head(root) { "HEAD" } else { EMPTY_TREE };
    diff_since(root, base)
}

/// `base` against the working tree, plus the untracked files.
fn diff_since(root: &Path, base: &str) -> AppResult<Vec<FileDiff>> {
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
