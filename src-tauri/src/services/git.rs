//! Git access through the `git` CLI with fixed arguments. Plain Rust, no Tauri types.
//! All commands run inside the project root and use `--relative` paths, so a
//! project that is a subfolder of a bigger repository only sees its own files.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};
use crate::models::{
    BranchChanges, DiffHunk, DiffLine, DiffLineKind, FileChangeStatus, FileDiff, GitOperation,
    GitOverview, GitSnapshot,
};
use crate::services::files::{is_binary, resolve_existing, validate_relative};

/// Git's well-known empty tree, used as the base when a repo has no commits yet.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_LINES_PER_FILE: usize = 4000;
/// Lines kept of the code a pull request comment is about.
const MAX_HUNK_LINES: usize = 200;
const MAX_UNTRACKED_FILES: usize = 300;
const MAX_UNTRACKED_BYTES: u64 = 512 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
/// A fetch this recent is good enough to start a worktree from.
const FETCH_FRESH: Duration = Duration::from_secs(5 * 60);
/// Names the folder of a removed worktree while it waits to be deleted.
const REMOVED_PREFIX: &str = ".removed-";
/// Writes a checkout's files on every core; git uses one by default.
const FAST_CHECKOUT: [&str; 2] = ["-c", "checkout.workers=0"];

fn command(root: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.args(["-c", "core.quotePath=false", "-c", "color.ui=never"])
        // `git diff` rewrites the index for files saved without a change, even without optional
        // locks, and the watcher would take that for one.
        .args(["-c", "diff.autoRefreshIndex=false"])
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
        return Ok(into_text(output.stdout));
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

/// The bytes as text, without copying them unless some are not UTF-8.
fn into_text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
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

/// Where the folder sits in its repository (`packages/app/`), empty at the root.
pub fn prefix(root: &Path) -> String {
    git(root, &["rev-parse", "--show-prefix"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// Whether commit `sha` is on this machine.
pub fn has_commit(root: &Path, sha: &str) -> bool {
    is_sha(sha) && ref_exists(root, &format!("{sha}^{{commit}}"))
}

/// Whether `sha`, a pull request's last commit, has something the checkout lacks: this machine
/// does not have it, or HEAD is behind it. One a local rewrite left aside is not.
pub fn has_newer_commits(root: &Path, sha: &str) -> bool {
    let past_head = || {
        is_within(root, "HEAD", sha) == Some(true) && is_within(root, sha, "HEAD") == Some(false)
    };
    is_sha(sha) && (!has_commit(root, sha) || past_head())
}

/// A commit's full id.
pub fn is_sha(sha: &str) -> bool {
    sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A workflow file as it was at `sha`, `None` when the commit or the file is not here.
pub fn workflow_at(root: &Path, sha: &str, path: &str) -> Option<String> {
    if !is_sha(sha) || !path.starts_with(".github/workflows/") {
        return None;
    }
    git(root, &["show", &format!("{sha}:{path}")]).ok()
}

/// The default branch and which copies of it exist.
struct DefaultBranch {
    name: String,
    local: bool,
    remote: bool,
}

/// What the refs say about a checkout, read with one `git` call.
struct Checkout {
    /// `None` when HEAD is detached.
    branch: Option<String>,
    /// The full and short id of HEAD, `None` before the first commit.
    commit: Option<(String, String)>,
    /// The checked-out branch is set to track a remote one, which may be gone.
    tracks: bool,
    /// Local branches, last committed first.
    branches: Vec<String>,
    default: Option<DefaultBranch>,
}

fn read_checkout(root: &Path) -> AppResult<Checkout> {
    let refs = git(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(HEAD)%00%(refname)%00%(objectname)%00%(objectname:short)%00%(upstream)%00%(symref)",
            "refs/heads",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
            "refs/remotes/origin/master",
        ],
    )?;
    let mut checkout = Checkout {
        branch: None,
        commit: None,
        tracks: false,
        branches: Vec::new(),
        default: None,
    };
    let mut origin_head = None;
    let mut origin = Vec::new();
    for line in refs.lines() {
        let fields: Vec<&str> = line.split('\0').collect();
        let [head, name, id, short, upstream, symref] = fields[..] else {
            continue;
        };
        if let Some(branch) = name.strip_prefix("refs/heads/") {
            if head == "*" {
                checkout.branch = Some(branch.to_string());
                checkout.commit = Some((id.to_string(), short.to_string()));
                checkout.tracks = !upstream.is_empty();
            }
            checkout.branches.push(branch.to_string());
        } else if name == "refs/remotes/origin/HEAD" {
            origin_head = symref.strip_prefix("refs/remotes/origin/");
        } else if let Some(branch) = name.strip_prefix("refs/remotes/origin/") {
            origin.push(branch);
        }
    }
    // No branch is marked when HEAD is detached or its branch has no commits yet.
    if checkout.branch.is_none() {
        checkout.branch = head_branch(root);
        checkout.commit = git(root, &["log", "-1", "--format=%H%x00%h"])
            .ok()
            .and_then(|out| {
                let (id, short) = out.trim().split_once('\0')?;
                Some((id.to_string(), short.to_string()))
            });
    }
    // Origin's default branch, else `main`, else `master`.
    let has_local = |name: &str| checkout.branches.iter().any(|b| b == name);
    let default = origin_head
        .or_else(|| {
            ["main", "master"]
                .into_iter()
                .find(|b| has_local(b) || origin.contains(b))
        })
        .map(|name| DefaultBranch {
            name: name.to_string(),
            local: has_local(name),
            remote: origin_head.is_some() || origin.contains(&name),
        });
    checkout.default = default;
    Ok(checkout)
}

/// The checkout's branch, branches and unpushed commits. Cheap: it reads no files.
pub fn overview(root: &Path) -> AppResult<GitOverview> {
    let checkout = read_checkout(root)?;
    let unpushed = unpushed(root, &checkout);
    Ok(overview_of(checkout, unpushed))
}

fn overview_of(checkout: Checkout, unpushed: Unpushed) -> GitOverview {
    GitOverview {
        branch: checkout.branch,
        branches: checkout.branches,
        head_short: checkout.commit.map(|(_, short)| short),
        default_branch: checkout.default.map(|d| d.name),
        ahead: unpushed.ahead,
        has_upstream: unpushed.has_upstream,
        // The command knows which hosts are connected.
        forge: None,
    }
}

struct Unpushed {
    /// Commits on HEAD that are not pushed: past the upstream, or past the default branch when
    /// the branch has no upstream yet. 0 without an `origin` remote to push to.
    ahead: u32,
    has_upstream: bool,
}

fn unpushed(root: &Path, checkout: &Checkout) -> Unpushed {
    let count = |from: &str| -> Option<u32> {
        git(root, &["rev-list", "--count", &format!("{from}..HEAD")])
            .ok()
            .and_then(|n| n.trim().parse().ok())
    };
    if checkout.commit.is_some() && checkout.tracks {
        // Fails when the remote branch is gone, which is like never having had one.
        if let Some(ahead) = count("@{upstream}") {
            return Unpushed {
                ahead,
                has_upstream: true,
            };
        }
    }
    let ahead = match (&checkout.commit, &checkout.default) {
        (Some(_), Some(d)) if d.remote => count(&format!("origin/{}", d.name)),
        (Some(_), Some(d)) if origin_url(root).is_some() => count(&d.name),
        _ => None,
    };
    Unpushed {
        ahead: ahead.unwrap_or(0),
        has_upstream: false,
    }
}

pub fn validate_branch_name(root: &Path, name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('-') || name.len() > 200 {
        return Err(AppError::InvalidInput("Invalid branch name".into()));
    }
    git(root, &["check-ref-format", "--branch", name])
        .map_err(|_| AppError::InvalidInput(format!("\"{name}\" is not a valid branch name")))?;
    Ok(name.to_string())
}

/// The branch a new worktree gets for what the user typed: lowercase, dashes for spaces.
pub fn worktree_branch(name: &str) -> String {
    name.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
}

pub fn switch_branch(root: &Path, name: &str) -> AppResult<()> {
    ensure_repo(root)?;
    let name = validate_branch_name(root, name)?;
    git(root, &fast_checkout(&["switch", &name])).map(|_| ())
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

/// Whether a file git still lists as unmerged under `root` has its conflict markers in it. One
/// solved by hand and not yet added has none; a file that is gone or not text can't have them.
fn has_conflict_markers(root: &Path) -> AppResult<bool> {
    let args = ["diff", "--name-only", "--diff-filter=U", "-z", "--relative"];
    let paths = git(root, &args)?;
    Ok(paths
        .split('\0')
        .filter(|path| !path.is_empty())
        .any(|path| {
            fs::read(root.join(path)).is_ok_and(|bytes| {
                !is_binary(&bytes)
                    && bytes
                        .split(|b| *b == b'\n')
                        .any(|line| line.starts_with(b"<<<<<<< "))
            })
        }))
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
    // Adding everything would take a stopped cherry-pick's or stash pop's markers as solved.
    if has_conflict_markers(root)? {
        return Err(AppError::InvalidInput("Fix the conflicts first".into()));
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

/// Whether everything on `name` is also on `other`; `None` when one of them is not here.
fn is_within(root: &Path, name: &str, other: &str) -> Option<bool> {
    if !ref_exists(root, &format!("{name}^{{commit}}"))
        || !ref_exists(root, &format!("{other}^{{commit}}"))
    {
        return None;
    }
    Some(git(root, &["merge-base", "--is-ancestor", name, other]).is_ok())
}

/// Whether the checkout has no commits past `sha`; `None` when that commit is not on this machine.
pub fn head_is_within(root: &Path, sha: &str) -> Option<bool> {
    is_sha(sha).then(|| is_within(root, "HEAD", sha)).flatten()
}

/// The full id of HEAD, `None` before the first commit.
pub fn head_sha(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
}

/// Checks out the default branch, brought up to date with `origin`. It only fast-forwards, and
/// the folder's files move last and once: when git refuses (uncommitted changes in the way, the
/// branch in use by another worktree) the folder keeps the branch it had.
pub fn sync_default(root: &Path) -> AppResult<()> {
    ensure_repo(root)?;
    let checkout = read_checkout(root)?;
    let Some(default) = checkout.default else {
        return Err(AppError::InvalidInput("This repo has no main branch".into()));
    };
    let name = default.name.as_str();
    git_remote(root, &["fetch", "origin", name])?;
    let local = format!("refs/heads/{name}");
    let remote = format!("refs/remotes/origin/{name}");
    if !default.local {
        let track = format!("origin/{name}");
        return git(root, &fast_checkout(&["switch", "-c", name, "--track", &track])).map(|_| ());
    }
    // Commits of its own that are not pushed are fine, as long as origin has nothing new.
    let behind = is_within(root, &remote, &local) == Some(false);
    if behind && is_within(root, &local, &remote) == Some(false) {
        return Err(AppError::Git(format!(
            "“{name}” has commits that are not on origin, so it can't be fast-forwarded"
        )));
    }
    if checkout.branch.as_deref() == Some(name) {
        return git(root, &["merge", "--ff-only", &remote]).map(|_| ());
    }
    if behind {
        // Moves the branch without checking it out. Without a `+`, git only fast-forwards it.
        git(root, &["fetch", "--quiet", ".", &format!("{remote}:{local}")])?;
    }
    git(root, &fast_checkout(&["switch", name])).map(|_| ())
}

/// Pushes to the branch's upstream, or to `origin/<branch>` when it has none yet.
pub fn push(root: &Path, branch: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let upstream = format!("{branch}@{{upstream}}");
    if git(root, &["rev-parse", "--verify", "--quiet", &upstream]).is_ok() {
        return push_or_look(root, branch, &["push"]);
    }
    if git(root, &["remote", "get-url", "origin"]).is_err() {
        return Err(AppError::Git("This repo has no origin remote to push to".into()));
    }
    push_or_look(root, branch, &["push", "-u", "origin", branch])
}

/// Runs a push of `branch`. When it is refused, origin's copy is fetched, so the next read tells
/// that it moved; the refusal is still the answer.
fn push_or_look(root: &Path, branch: &str, args: &[&str]) -> AppResult<()> {
    git_remote(root, args).map(|_| ()).inspect_err(|_| {
        fetch_branch(root, branch);
    })
}

/// Puts a rebased or amended branch over origin's copy of it. Only when `rewritten` says so,
/// so never on the default branch, and refused when origin has something this machine didn't see.
pub fn force_push(root: &Path, branch: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    if !rewritten(root, &read_checkout(root)?) {
        return Err(AppError::InvalidInput(format!(
            "“{branch}” was not rewritten since it was pushed"
        )));
    }
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    let args = ["push", "--force-with-lease", "--force-if-includes", "origin", &refspec];
    push_or_look(root, branch, &args)
}

/// What a pull request from the checked-out branch depends on.
pub struct BranchFacts {
    pub default_branch: Option<String>,
    /// Commits on the branch that the default branch lacks; `None` when they can't be compared.
    pub commits: Option<u32>,
    /// `origin/<branch>` is missing or behind the branch.
    pub needs_push: bool,
    pub last_subject: String,
}

pub fn branch_facts(root: &Path, branch: &str) -> AppResult<BranchFacts> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let default = read_checkout(root)?.default;
    let count = |from: &str| -> Option<u32> {
        git(root, &["rev-list", "--count", &format!("{from}..HEAD")])
            .ok()
            .and_then(|n| n.trim().parse().ok())
    };
    let commits = default.as_ref().and_then(|d| {
        count(&if d.remote {
            format!("refs/remotes/origin/{}", d.name)
        } else {
            format!("refs/heads/{}", d.name)
        })
    });
    Ok(BranchFacts {
        commits,
        needs_push: count(&format!("refs/remotes/origin/{branch}")) != Some(0),
        last_subject: git(root, &["log", "-1", "--format=%s"])
            .map(|s| s.trim().to_string())
            .unwrap_or_default(),
        default_branch: default.map(|d| d.name),
    })
}

/// What a pull request from the checked-out `branch` into `base` would carry: its commits
/// since the two parted, in the whole repository. `None` when this machine can't compare them.
pub fn branch_changes(
    root: &Path,
    branch: &str,
    base: &str,
) -> AppResult<Option<BranchChanges>> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let base = validate_branch_name(root, base)?;
    // GitHub compares with its own copy of the base, so origin's comes first.
    let Some(from) = [
        format!("refs/remotes/origin/{base}"),
        format!("refs/heads/{base}"),
    ]
    .into_iter()
    .find(|name| ref_exists(root, name)) else {
        return Ok(None);
    };
    let commits = git(root, &["rev-list", "--count", &format!("{from}..HEAD")])?;
    // Three dots: from where the branches parted, as a pull request does. It fails when
    // they share no history.
    let range = format!("{from}...HEAD");
    let Ok(raw) = git(root, &["diff", "--numstat", "--no-ext-diff", "-M", &range]) else {
        return Ok(None);
    };
    let (files, additions, deletions) = sum_numstat(&raw);
    Ok(Some(BranchChanges {
        commits: commits.trim().parse().unwrap_or_default(),
        files,
        additions,
        deletions,
    }))
}

/// Files, added lines and removed lines of a `--numstat`. Binary files have no lines.
fn sum_numstat(raw: &str) -> (u32, u32, u32) {
    raw.lines().fold((0, 0, 0), |(files, added, removed), line| {
        let mut counts = line.split('\t').map(|n| n.parse::<u32>().unwrap_or(0));
        (
            files + 1,
            added + counts.next().unwrap_or(0),
            removed + counts.next().unwrap_or(0),
        )
    })
}

/// Gets `origin/<branch>` up to date. A branch that tracks something else (the default branch,
/// a fork) is pushed by name, so what it tracks is left alone.
pub fn publish(root: &Path, branch: &str) -> AppResult<()> {
    ensure_repo(root)?;
    require_head(root, branch)?;
    let upstream = format!("{branch}@{{upstream}}");
    match git(root, &["rev-parse", "--abbrev-ref", &upstream]) {
        Ok(name) if name.trim() != format!("origin/{branch}") => {
            let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
            git_remote(root, &["push", "origin", &refspec]).map(|_| ())
        }
        _ => push(root, branch),
    }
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
fn base_ref(root: &Path) -> AppResult<String> {
    let Some(default) = read_checkout(root)?.default else {
        return Ok("HEAD".to_string());
    };
    let remote = format!("origin/{}", default.name);
    if refresh_default(root, &default.name) && ref_exists(root, &format!("refs/remotes/{remote}")) {
        return Ok(remote);
    }
    Ok(if default.local { default.name } else { remote })
}

/// When each repository's default branch was last fetched here. Held while fetching: a worktree
/// created while `prepare_worktree` still fetches waits for that fetch, not for its own.
static FETCHED: LazyLock<Mutex<HashMap<(PathBuf, String), Instant>>> =
    LazyLock::new(Mutex::default);

/// Fetches origin's default branch, unless it was just fetched. False when it could not.
fn refresh_default(root: &Path, default: &str) -> bool {
    // Times have no invariant a panic could break, so a poisoned lock is still usable.
    let mut fetched = FETCHED.lock().unwrap_or_else(|e| e.into_inner());
    let key = (root.to_path_buf(), default.to_string());
    if fetched
        .get(&key)
        .is_some_and(|at| at.elapsed() < FETCH_FRESH)
    {
        return true;
    }
    let done = fetch_branch(root, default);
    if done {
        fetched.insert(key, Instant::now());
    }
    done
}

/// Refreshes what a new worktree starts from ahead of time, while the user types its name.
pub fn prepare_worktree(root: &Path) -> AppResult<()> {
    if let Some(default) = read_checkout(root)?.default {
        refresh_default(root, &default.name);
    }
    Ok(())
}

fn fast_checkout<'a>(args: &[&'a str]) -> Vec<&'a str> {
    [&FAST_CHECKOUT[..], args].concat()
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
        git(root, &fast_checkout(&["worktree", "add", &path, &branch]))?;
    } else {
        if !has_head(root) {
            return Err(AppError::InvalidInput(
                "Make a first commit before adding a worktree".into(),
            ));
        }
        let base = base_ref(root)?;
        let args = ["worktree", "add", "--no-track", "-b", &branch, &path, &base];
        git(root, &fast_checkout(&args))?;
    }
    Ok(folder.canonicalize()?)
}

/// Adds a worktree on a new `feat/<number>` branch, cut from the default branch, so an
/// unattended run never moves a checkout. Returns the branch and the folder.
pub fn add_run_worktree(root: &Path, dir: &Path) -> AppResult<(String, PathBuf)> {
    ensure_repo(root)?;
    loop {
        let number = 100_000 + uuid::Uuid::new_v4().as_u128() % 900_000;
        let branch = format!("feat/{number}");
        let taken = ref_exists(root, &format!("refs/heads/{branch}"))
            || dir.join(folder_name(&branch)?).exists();
        if !taken {
            let path = add_worktree(root, dir, &branch)?;
            return Ok((branch, path));
        }
    }
}

/// Removes a worktree. Without `force`, git refuses when it has uncommitted or
/// untracked files, which comes back as `NeedsForce`.
///
/// Deleting a big folder (`node_modules`) takes a while, so it is only moved aside here and
/// deleted in the background; `sweep_removed` finishes the job if the app quits before.
pub fn remove_worktree(root: &Path, path: &Path, force: bool) -> AppResult<()> {
    ensure_repo(root)?;
    if !path.exists() {
        return git(root, &["worktree", "prune"]).map(|_| ());
    }
    // Git checks for submodules itself, but only while the folder is where it expects it.
    if !force && path.join(".gitmodules").exists() {
        return forget_worktree(root, path, force);
    }
    // Untracked files count even when the user's git config hides them.
    let status = ["status", "--porcelain", "--untracked-files=normal"];
    if !force && !git(path, &status)?.trim().is_empty() {
        return Err(AppError::NeedsForce(
            "This worktree has changes that are not committed".into(),
        ));
    }
    let aside = path.with_file_name(format!("{REMOVED_PREFIX}{}", uuid::Uuid::new_v4()));
    if fs::rename(path, &aside).is_err() {
        return forget_worktree(root, path, force);
    }
    if let Err(e) = forget_worktree(root, path, force) {
        // Git kept it (it is locked, say): put it back as it was.
        fs::rename(&aside, path)?;
        return Err(e);
    }
    thread::spawn(move || fs::remove_dir_all(aside));
    Ok(())
}

/// `git worktree remove`, which also deletes the folder when it is still there.
fn forget_worktree(root: &Path, path: &Path, force: bool) -> AppResult<()> {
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

/// The folders of every checkout of the repository `root` is in, the main one too, as git
/// recorded them. None outside of a repository; in one, git failing to say is an error.
pub fn worktrees(root: &Path) -> AppResult<Vec<PathBuf>> {
    let in_repo = |dir: &Path| dir.join(".git").symlink_metadata().is_ok();
    if !root.ancestors().any(in_repo) {
        return Ok(Vec::new());
    }
    let out = git(root, &["worktree", "list", "--porcelain", "-z"])?;
    Ok(out
        .split('\0')
        .filter_map(|field| field.strip_prefix("worktree "))
        .map(PathBuf::from)
        .collect())
}

/// Deletes the folders of removed worktrees that were left behind under `dir`
/// (`<dir>/<project>/<folder>`).
pub fn sweep_removed(dir: &Path) {
    let folders = |dir: &Path| fs::read_dir(dir).into_iter().flatten().flatten();
    for project in folders(dir) {
        for folder in folders(&project.path()) {
            if folder
                .file_name()
                .to_string_lossy()
                .starts_with(REMOVED_PREFIX)
            {
                let _ = fs::remove_dir_all(folder.path());
            }
        }
    }
}

/// The copies of the default branch there are to compare HEAD with, origin's first.
fn base_candidates(default: &DefaultBranch) -> impl Iterator<Item = String> {
    [
        (default.remote, format!("origin/{}", default.name)),
        (default.local, default.name.clone()),
    ]
    .into_iter()
    .filter_map(|(exists, name)| exists.then_some(name))
}

/// The commit the Changes view compares against: where HEAD left the default branch
/// (`origin/<default>` when it exists, else the local one). On the default branch that is
/// HEAD itself, or an older commit when it has unpushed work. `head` when there is no default
/// branch to compare with.
fn diff_base(root: &Path, checkout: &Checkout, head: &str) -> String {
    let Some(default) = &checkout.default else {
        return head.to_string();
    };
    for name in base_candidates(default) {
        if let Ok(out) = git(root, &["merge-base", "HEAD", &name]) {
            let sha = out.trim();
            if !sha.is_empty() {
                return sha.to_string();
            }
        }
    }
    head.to_string()
}

/// The merge or rebase git was left halfway through, told by what it keeps meanwhile.
fn operation(root: &Path) -> Option<GitOperation> {
    let dir = git_dirs(root).ok()?.git;
    if dir.join("MERGE_HEAD").exists() {
        return Some(GitOperation::Merge);
    }
    ["rebase-merge", "rebase-apply"]
        .iter()
        .any(|name| dir.join(name).is_dir())
        .then_some(GitOperation::Rebase)
}

/// The default branch, when merging it into HEAD would conflict. It compares with what was
/// last fetched, and touches neither the files nor the index. `None` also when git can't tell
/// (too old for `merge-tree`, no shared history).
fn conflicts_with(root: &Path, checkout: &Checkout) -> Option<String> {
    checkout.commit.as_ref()?;
    let base = base_candidates(checkout.default.as_ref()?)
        .find(|name| checkout.branch.as_ref() != Some(name))?;
    let args = [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "HEAD",
        &base,
    ];
    // 1 says there are conflicts; 0 that there are none; anything else is a failure.
    let conflicts = command(root, &args).output().ok()?.status.code() == Some(1);
    conflicts.then_some(base)
}

/// The merge or rebase left halfway, else the default branch when it conflicts with HEAD.
pub fn conflicts(root: &Path) -> AppResult<(Option<GitOperation>, Option<String>)> {
    Ok(match operation(root) {
        Some(operation) => (Some(operation), None),
        None => (None, conflicts_with(root, &read_checkout(root)?)),
    })
}

/// What the project watch needs of a checkout.
pub struct Glance {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub on_default: bool,
    /// A merge or rebase is left halfway.
    pub halfway: bool,
    /// It is, or the default branch conflicts with HEAD as last fetched.
    pub conflicts: bool,
}

/// Reads no files and fetches nothing.
pub fn glance(root: &Path) -> AppResult<Glance> {
    let checkout = read_checkout(root)?;
    let halfway = operation(root).is_some();
    let conflicts = halfway || conflicts_with(root, &checkout).is_some();
    let default = checkout.default.map(|d| d.name);
    Ok(Glance {
        on_default: checkout.branch.is_some() && checkout.branch == default,
        branch: checkout.branch,
        head: checkout.commit.map(|(id, _)| id),
        halfway,
        conflicts,
    })
}

/// Whether the checked-out branch was rebased or amended after it was pushed: origin's copy is
/// not part of it, yet this machine had that commit, as the branch's reflog tells. One someone
/// else pushed is not there. Never the default branch, nor a detached HEAD.
fn rewritten(root: &Path, checkout: &Checkout) -> bool {
    let Some(branch) = checkout.branch.as_deref() else {
        return false;
    };
    if checkout.default.as_ref().is_some_and(|d| d.name == branch) {
        return false;
    }
    let remote = format!("refs/remotes/origin/{branch}");
    if is_within(root, &remote, "HEAD") != Some(false) {
        return false;
    }
    let Ok(pushed) = git(root, &["rev-parse", "--verify", "--quiet", &remote]) else {
        return false;
    };
    let local = format!("refs/heads/{branch}");
    git(root, &["reflog", "show", "--format=%H", &local])
        .is_ok_and(|log| log.lines().any(|id| id == pushed.trim()))
}

/// How many commits of origin's copy of the checked-out branch HEAD lacks, as last fetched; 0
/// without one or with a detached HEAD.
fn behind(root: &Path, checkout: &Checkout) -> u32 {
    let Some(branch) = checkout.branch.as_deref() else {
        return 0;
    };
    let range = format!("HEAD..refs/remotes/origin/{branch}");
    git(root, &["rev-list", "--count", &range])
        .ok()
        .and_then(|n| n.trim().parse().ok())
        .unwrap_or(0)
}

/// The checkout's overview and everything it changed. The parts do not depend on each other,
/// so their `git` calls run at the same time.
pub fn snapshot(root: &Path) -> AppResult<GitSnapshot> {
    let checkout = read_checkout(root)?;
    let head = match &checkout.commit {
        Some((id, _)) => id.clone(),
        None => EMPTY_TREE.to_string(),
    };
    let (unpushed, untracked, working, branch, stopped, rewritten, behind) = thread::scope(|scope| {
        let unpushed = scope.spawn(|| unpushed(root, &checkout));
        // Halfway through one, its own conflicts are what there is to tell.
        let stopped = scope.spawn(|| match operation(root) {
            Some(operation) => (Some(operation), None),
            None => (None, conflicts_with(root, &checkout)),
        });
        let rewritten = scope.spawn(|| rewritten(root, &checkout));
        let behind = scope.spawn(|| behind(root, &checkout));
        let untracked = scope.spawn(|| untracked_files(root));
        let working = scope.spawn(|| tracked_diff(root, &head));
        let base = match checkout.commit {
            Some(_) => diff_base(root, &checkout, &head),
            None => head.clone(),
        };
        // On the default branch with nothing unpushed both diffs are the same one.
        let branch = (base != head).then(|| tracked_diff(root, &base));
        (
            unpushed.join(),
            untracked.join(),
            working.join(),
            branch,
            stopped.join(),
            rewritten.join(),
            behind.join(),
        )
    });
    let panicked = |_| AppError::internal("a git thread panicked");
    let (operation, conflicts_with) = stopped.map_err(panicked)?;
    let rewritten = rewritten.map_err(panicked)?;
    let behind = behind.map_err(panicked)?;
    Ok(GitSnapshot {
        overview: overview_of(checkout, unpushed.map_err(panicked)?),
        working: working.map_err(panicked)??,
        branch: branch.transpose()?,
        untracked: untracked.map_err(panicked)??,
        operation,
        conflicts_with,
        rewritten,
        behind,
    })
}

/// Where git keeps what it knows of a checkout.
pub struct GitDirs {
    /// HEAD and the index. A linked worktree has its own, inside the shared one.
    pub git: PathBuf,
    /// The refs and the config, shared by the repository's checkouts.
    pub common: PathBuf,
}

pub fn git_dirs(root: &Path) -> AppResult<GitDirs> {
    let out = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    )?;
    let mut lines = out.lines();
    let mut next = || -> AppResult<PathBuf> {
        let line = lines
            .next()
            .ok_or_else(|| AppError::internal("git did not name its folder"))?;
        Ok(Path::new(line).canonicalize()?)
    };
    Ok(GitDirs {
        git: next()?,
        common: next()?,
    })
}

/// Whether git ignores every one of `paths`, relative to `root`. A tracked file is never ignored.
/// False when git can't tell.
pub fn all_ignored(root: &Path, paths: &[&Path]) -> bool {
    let mut cmd = command(root, &["check-ignore", "-z", "--stdin"]);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let Some(mut stdin) = child.stdin.take() else {
        return false;
    };
    // `./` keeps a leading `:` from being read as a pathspec's magic.
    let input: Vec<u8> = paths
        .iter()
        .flat_map(|path| [b"./", path.as_os_str().as_bytes(), b"\0"].concat())
        .collect();
    // From a thread, as git answers while it reads.
    let writer = thread::spawn(move || stdin.write_all(&input));
    let output = child.wait_with_output();
    let written = writer.join().is_ok_and(|result| result.is_ok());
    // It names the ignored ones, and ends with 1 when there are none.
    written
        && output.is_ok_and(|out| {
            matches!(out.status.code(), Some(0 | 1))
                && out.stdout.iter().filter(|&&byte| byte == 0).count() == paths.len()
        })
}

/// `base` against the working tree, without the untracked files.
fn tracked_diff(root: &Path, base: &str) -> AppResult<Vec<FileDiff>> {
    diff(root, &["--relative", base])
}

fn diff(root: &Path, args: &[&str]) -> AppResult<Vec<FileDiff>> {
    let fixed = [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "-M",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];
    git(root, &[&fixed, args].concat()).map(|raw| parse_unified_diff(&raw))
}

/// What commit `sha` of pull request `number` changed, against its first parent. The whole
/// commit, as GitHub shows it, also when the project is a folder of the repository. One that
/// isn't here, such as someone else's, is fetched first.
pub fn pull_commit_diff(root: &Path, number: u64, sha: &str) -> AppResult<Vec<FileDiff>> {
    commit_diff(root, sha, &format!("refs/pull/{number}/head"), "GitHub")
}

/// The same for a commit of GitLab's merge request `number`.
pub fn merge_request_commit_diff(root: &Path, number: u64, sha: &str) -> AppResult<Vec<FileDiff>> {
    let head = format!("refs/merge-requests/{number}/head");
    commit_diff(root, sha, &head, "GitLab")
}

/// `head` is the ref `origin` keeps the pull request under.
fn commit_diff(root: &Path, sha: &str, head: &str, forge: &str) -> AppResult<Vec<FileDiff>> {
    if !is_sha(sha) {
        return Err(AppError::InvalidInput("Invalid commit".into()));
    }
    if !has_commit(root, sha) {
        fetch_branch(root, head);
        if !has_commit(root, sha) {
            return Err(AppError::Git(format!("Can't get that commit from {forge}")));
        }
    }
    let parent = format!("{sha}^");
    let from = if ref_exists(root, &parent) { parent.as_str() } else { EMPTY_TREE };
    diff(root, &[from, sha, "--"])
}

fn untracked_files(root: &Path) -> AppResult<Vec<FileDiff>> {
    let paths = git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    Ok(paths
        .split('\0')
        .filter(|s| !s.is_empty())
        .take(MAX_UNTRACKED_FILES)
        .map(|rel| untracked_diff(root, rel))
        .collect())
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
            section: String::new(),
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

impl OpenHunk {
    /// Numbers the hunk's next line and counts it off.
    fn read(&mut self, line: &str) -> DiffLine {
        let (kind, text) = match line.as_bytes().first() {
            Some(b'+') => (DiffLineKind::Add, &line[1..]),
            Some(b'-') => (DiffLineKind::Remove, &line[1..]),
            Some(b' ') => (DiffLineKind::Context, &line[1..]),
            None => (DiffLineKind::Context, ""),
            _ => (DiffLineKind::Context, line),
        };
        let old_line = (kind != DiffLineKind::Add).then_some(self.old_no);
        let new_line = (kind != DiffLineKind::Remove).then_some(self.new_no);
        if old_line.is_some() {
            self.old_left = self.old_left.saturating_sub(1);
            self.old_no += 1;
        }
        if new_line.is_some() {
            self.new_left = self.new_left.saturating_sub(1);
            self.new_no += 1;
        }
        DiffLine {
            kind,
            old_line,
            new_line,
            text: text.to_string(),
        }
    }
}

/// The last lines of a hunk on its own (`@@ -1,2 +1,3 @@`, then its lines), which is how a pull
/// request comment carries the code it is about: it ends at the commented line.
pub fn hunk_lines(raw: &str) -> Vec<DiffLine> {
    let mut rest = raw.lines();
    let Some((old_start, old_lines, new_start, new_lines)) =
        rest.next().and_then(parse_hunk_header)
    else {
        return Vec::new();
    };
    let mut open = OpenHunk {
        old_left: old_lines,
        new_left: new_lines,
        old_no: old_start,
        new_no: new_start,
    };
    let mut lines: Vec<DiffLine> = rest
        .filter(|line| !line.starts_with('\\'))
        .map(|line| open.read(line))
        .collect();
    lines.split_off(lines.len().saturating_sub(MAX_HUNK_LINES))
}

/// The lines of one file's hunks, as GitLab gives them without the file's header, down to line
/// `line`, of the old file when `removed`. Empty when the hunks don't have it.
pub fn lines_up_to(hunks: &str, line: u32, removed: bool) -> Vec<DiffLine> {
    let raw = format!("diff --git a/f b/f\n--- a/f\n+++ b/f\n{hunks}");
    for hunk in parse_unified_diff(&raw).into_iter().flat_map(|f| f.hunks) {
        let at = hunk.lines.iter().position(|l| match removed {
            true => l.kind == DiffLineKind::Remove && l.old_line == Some(line),
            false => l.new_line == Some(line),
        });
        if let Some(at) = at {
            let mut lines = hunk.lines;
            lines.truncate(at + 1);
            return lines.split_off(lines.len().saturating_sub(MAX_HUNK_LINES));
        }
    }
    Vec::new()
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
                let read = open.read(line);
                match read.kind {
                    DiffLineKind::Add => file.additions += 1,
                    DiffLineKind::Remove => file.deletions += 1,
                    DiffLineKind::Context => {}
                }
                if rendered_lines < MAX_LINES_PER_FILE {
                    if let Some(h) = file.hunks.last_mut() {
                        h.lines.push(read);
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
                    section: line.splitn(3, "@@").nth(2).unwrap_or_default().trim().to_string(),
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn output_text_is_not_copied_and_bad_bytes_are_replaced() {
        let bytes = b"diff".to_vec();
        let start = bytes.as_ptr();
        let text = into_text(bytes);
        assert_eq!((text.as_str(), text.as_ptr()), ("diff", start));
        assert_eq!(into_text(b"a\xffb".to_vec()), "a\u{fffd}b");
    }

    /// A repository with one commit on `main`, in a folder of its own that goes with it.
    pub(crate) struct Repo {
        dir: PathBuf,
    }

    impl Repo {
        pub(crate) fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("tiny-coder-git-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(dir.join("repo")).expect("temp dir");
            let repo = Repo {
                dir: dir.canonicalize().expect("temp dir"),
            };
            repo.git(&["init", "-q", "-b", "main"]);
            for (key, value) in [("user.name", "Test"), ("user.email", "test@example.com")] {
                repo.git(&["config", key, value]);
            }
            repo.git(&["config", "commit.gpgsign", "false"]);
            repo.write("a.txt", "one\n");
            repo.commit("first");
            repo
        }

        pub(crate) fn root(&self) -> PathBuf {
            self.dir.join("repo")
        }

        pub(crate) fn git(&self, args: &[&str]) -> String {
            git(&self.root(), args).expect("git works")
        }

        pub(crate) fn write(&self, name: &str, text: &str) {
            fs::write(self.root().join(name), text).expect("file written");
        }

        pub(crate) fn commit(&self, message: &str) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "-m", message]);
        }

        /// Adds a bare `origin` that has `main`.
        pub(crate) fn add_origin(&self) {
            let remote = self.dir.join("remote.git").to_string_lossy().to_string();
            self.git(&["init", "-q", "--bare", "-b", "main", &remote]);
            self.git(&["remote", "add", "origin", &remote]);
            self.git(&["push", "-q", "-u", "origin", "main"]);
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn paths(files: &[FileDiff]) -> Vec<&str> {
        files.iter().map(|f| f.path.as_str()).collect()
    }

    #[test]
    fn reading_the_changes_leaves_the_index_alone() {
        use std::os::unix::fs::MetadataExt;
        let repo = Repo::new();
        // The same text at another time, for which `git diff` would rewrite the index.
        fs::File::options()
            .write(true)
            .open(repo.root().join("a.txt"))
            .expect("file")
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(3600))
            .expect("time set");
        let index = || fs::metadata(repo.root().join(".git/index")).expect("index").ino();
        let before = index();
        let snapshot = snapshot(&repo.root()).expect("snapshot");
        assert!(snapshot.working.is_empty());
        assert_eq!(index(), before);
    }

    #[test]
    fn only_paths_git_ignores_count_as_ignored() {
        let repo = Repo::new();
        repo.write(".gitignore", "target/\nvendor/\n*.log\n");
        for dir in ["target", "vendor"] {
            fs::create_dir(repo.root().join(dir)).expect("dir");
        }
        repo.write("target/out", "x");
        repo.write("b.log", "x");
        repo.write("kept.log", "x");
        repo.write("vendor/kept", "x");
        repo.git(&["add", "-f", "kept.log", "vendor/kept"]);
        let ignored = |paths: &[&str]| {
            let paths: Vec<&Path> = paths.iter().map(Path::new).collect();
            all_ignored(&repo.root(), &paths)
        };
        assert!(ignored(&["target/out", "b.log", "target"]));
        assert!(!ignored(&["b.log", "a.txt"]));
        // Tracked, whatever the rules say.
        assert!(!ignored(&["kept.log"]));
        assert!(!ignored(&["vendor"]));
        // Gone, and a name git would otherwise read as a pattern.
        assert!(!ignored(&[":(top)gone"]));
        assert!(ignored(&[":odd.log"]));
    }

    #[test]
    fn a_commit_shows_only_its_own_changes() {
        let repo = Repo::new();
        let first = repo.git(&["rev-parse", "HEAD"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        let second = repo.git(&["rev-parse", "HEAD"]);
        repo.write("a.txt", "three\n");
        let changed = |sha: &str| {
            let files = pull_commit_diff(&repo.root(), 1, sha.trim()).expect("diff");
            let file = &files[0];
            (files.len(), file.status, file.additions, file.deletions)
        };
        assert_eq!(changed(&second), (1, FileChangeStatus::Modified, 1, 1));
        // The first commit has nothing before it.
        assert_eq!(changed(&first), (1, FileChangeStatus::Added, 1, 0));
        assert!(pull_commit_diff(&repo.root(), 1, "--output=x").is_err());
    }

    #[test]
    fn a_snapshot_tells_the_branch_from_what_is_not_committed() {
        let repo = Repo::new();
        repo.write("a.txt", "two\n");
        repo.write("new.txt", "hi\n");
        // On the default branch both lists are the same, so only one comes back.
        let snap = snapshot(&repo.root()).expect("snapshot");
        assert_eq!(snap.overview.branch.as_deref(), Some("main"));
        assert_eq!(snap.overview.default_branch.as_deref(), Some("main"));
        assert!(snap.branch.is_none());
        assert_eq!(paths(&snap.working), ["a.txt"]);
        assert_eq!(paths(&snap.untracked), ["new.txt"]);

        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.commit("second");
        repo.write("a.txt", "three\n");
        let snap = snapshot(&repo.root()).expect("snapshot");
        assert_eq!(snap.overview.branch.as_deref(), Some("feat/x"));
        assert_eq!(snap.overview.branches.len(), 2);
        assert_eq!(paths(&snap.working), ["a.txt"]);
        assert_eq!(
            snap.branch.as_deref().map(paths),
            Some(vec!["a.txt", "new.txt"])
        );
        assert!(snap.untracked.is_empty());
    }

    #[test]
    fn a_folder_knows_where_it_sits_in_the_repository() {
        let repo = Repo::new();
        fs::create_dir_all(repo.root().join("packages/app")).expect("folder");
        assert_eq!(prefix(&repo.root()), "");
        assert_eq!(prefix(&repo.root().join("packages/app")), "packages/app/");
    }

    #[test]
    fn a_long_hunk_keeps_its_last_lines() {
        let body = "+x\n".repeat(MAX_HUNK_LINES + 10);
        let lines = hunk_lines(&format!("@@ -0,0 +1,900 @@\n{body}-gone\n\\ No newline at end of file"));
        assert_eq!(lines.len(), MAX_HUNK_LINES);
        let last = lines.last().expect("lines");
        assert_eq!((last.kind, last.old_line, last.new_line), (DiffLineKind::Remove, Some(0), None));
        assert_eq!(lines[MAX_HUNK_LINES - 2].new_line, Some(MAX_HUNK_LINES as u32 + 10));
        assert!(hunk_lines("not a hunk").is_empty());
    }

    #[test]
    fn unpushed_commits_count_from_origin() {
        let repo = Repo::new();
        let remote = repo.dir.join("remote.git").to_string_lossy().to_string();
        repo.git(&["init", "-q", "--bare", "-b", "main", &remote]);
        repo.git(&["remote", "add", "origin", &remote]);
        repo.git(&["push", "-q", "-u", "origin", "main"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        let seen = overview(&repo.root()).expect("overview");
        assert!(seen.has_upstream);
        assert_eq!(seen.ahead, 1);
        // A new branch has no upstream: it counts from origin's default branch.
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        let seen = overview(&repo.root()).expect("overview");
        assert!(!seen.has_upstream);
        assert_eq!(seen.ahead, 1);
    }

    #[test]
    fn branch_changes_count_only_what_was_committed_since_the_base() {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        let changes = |base: &str| branch_changes(&repo.root(), "feat/x", base);
        assert_eq!(changes("main").expect("read"), Some(BranchChanges::default()));

        repo.write("a.txt", "two\nthree\n");
        repo.commit("second");
        repo.write("b.txt", "new\n");
        repo.commit("third");
        // The base moving on is not part of the branch.
        repo.git(&["switch", "-q", "main"]);
        repo.write("c.txt", "elsewhere\n");
        repo.commit("on main");
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["switch", "-q", "feat/x"]);
        // Neither is what is not committed.
        repo.write("a.txt", "dirty\n");
        repo.write("untracked.txt", "x\n");
        assert_eq!(
            changes("main").expect("read"),
            Some(BranchChanges {
                commits: 2,
                files: 2,
                additions: 3,
                deletions: 1,
            })
        );
        // A base this machine doesn't have can't be compared; a bad name is refused.
        assert_eq!(changes("release").expect("read"), None);
        assert!(changes("--output=x").is_err());
        assert!(branch_changes(&repo.root(), "main", "feat/x").is_err());
    }

    #[test]
    fn numstat_counts_binary_files_without_lines() {
        assert_eq!(
            sum_numstat("3\t1\ta.txt\n-\t-\tlogo.png\n10\t0\tsrc/{a => b}/c.rs\n"),
            (3, 13, 1)
        );
        assert_eq!(sum_numstat(""), (0, 0, 0));
    }

    #[test]
    fn a_branch_needs_a_push_until_origin_has_all_of_it() {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        let facts = branch_facts(&repo.root(), "feat/x").expect("facts");
        assert_eq!(facts.default_branch.as_deref(), Some("main"));
        assert_eq!(facts.commits, Some(0));
        assert!(facts.needs_push);

        repo.write("a.txt", "two\n");
        repo.commit("second");
        let facts = branch_facts(&repo.root(), "feat/x").expect("facts");
        assert_eq!(facts.commits, Some(1));
        assert_eq!(facts.last_subject, "second");

        publish(&repo.root(), "feat/x").expect("pushed");
        assert!(!branch_facts(&repo.root(), "feat/x").expect("facts").needs_push);
        assert!(overview(&repo.root()).expect("overview").has_upstream);

        repo.write("a.txt", "three\n");
        repo.commit("third");
        assert!(branch_facts(&repo.root(), "feat/x").expect("facts").needs_push);
        // Only the checked-out branch is read or pushed.
        assert!(branch_facts(&repo.root(), "main").is_err());
        assert!(publish(&repo.root(), "main").is_err());
    }

    #[test]
    fn publishing_a_branch_that_tracks_another_leaves_that_one_alone() {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["config", "push.default", "upstream"]);
        repo.git(&["switch", "-q", "-c", "feat/x", "--track", "origin/main"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        let main = repo.git(&["rev-parse", "origin/main"]);

        publish(&repo.root(), "feat/x").expect("pushed");

        assert_eq!(repo.git(&["rev-parse", "origin/main"]), main);
        assert_eq!(
            repo.git(&["rev-parse", "origin/feat/x"]),
            repo.git(&["rev-parse", "HEAD"])
        );
    }

    #[test]
    fn empty_detached_and_missing_repos_are_told_apart() {
        let repo = Repo::new();
        repo.git(&["switch", "-q", "--detach"]);
        let seen = overview(&repo.root()).expect("overview");
        assert_eq!(seen.branch, None);
        assert!(seen.head_short.is_some());

        repo.git(&["switch", "-q", "--orphan", "fresh"]);
        repo.write("b.txt", "x\n");
        let snap = snapshot(&repo.root()).expect("snapshot");
        assert_eq!(snap.overview.branch.as_deref(), Some("fresh"));
        assert_eq!(snap.overview.head_short, None);
        assert_eq!(paths(&snap.untracked), ["b.txt"]);

        assert!(matches!(overview(&repo.dir), Err(AppError::NotGitRepo)));
    }

    #[test]
    fn a_worktree_with_changes_is_only_removed_by_force() {
        let repo = Repo::new();
        let dir = repo.dir.join("worktrees").join("project");
        let path = add_worktree(&repo.root(), &dir, "feat/x").expect("worktree");
        // New files count, also for someone who keeps them out of `git status`.
        repo.git(&["config", "status.showUntrackedFiles", "no"]);
        fs::write(path.join("draft.txt"), "x").expect("file written");
        assert!(matches!(
            remove_worktree(&repo.root(), &path, false),
            Err(AppError::NeedsForce(_))
        ));
        assert!(path.join("draft.txt").exists());

        remove_worktree(&repo.root(), &path, true).expect("removed");
        assert!(!path.exists());
        assert_eq!(repo.git(&["worktree", "list"]).lines().count(), 1);
    }

    #[test]
    fn a_run_worktree_is_a_new_feat_branch_cut_from_the_default_branch() {
        let repo = Repo::new();
        repo.git(&["switch", "-q", "-c", "work"]);
        repo.write("work.txt", "x\n");
        repo.commit("work in progress");
        let dir = repo.dir.join("worktrees").join("project");

        let (first, path) = add_run_worktree(&repo.root(), &dir).expect("worktree");
        let (second, _) = add_run_worktree(&repo.root(), &dir).expect("worktree");

        let number = first.strip_prefix("feat/").expect("a feat branch");
        assert!(!number.is_empty() && number.chars().all(|c| c.is_ascii_digit()));
        assert_ne!(first, second);
        assert!(path.join("a.txt").exists());
        assert!(!path.join("work.txt").exists());
        assert_eq!(repo.git(&["branch", "--show-current"]).trim(), "work");
    }

    #[test]
    fn a_worktree_branch_is_lowercase_with_dashes_for_spaces() {
        assert_eq!(worktree_branch("Terminal work"), "terminal-work");
        assert_eq!(worktree_branch("  Fix   The\tBug  "), "fix-the-bug");
        assert_eq!(worktree_branch("Feat/New UI"), "feat/new-ui");
        assert_eq!(worktree_branch("   "), "");
    }

    #[test]
    fn a_locked_worktree_stays_where_it_was() {
        let repo = Repo::new();
        let dir = repo.dir.join("worktrees").join("project");
        let path = add_worktree(&repo.root(), &dir, "feat/x").expect("worktree");
        repo.git(&["worktree", "lock", &path.to_string_lossy()]);
        assert!(remove_worktree(&repo.root(), &path, false).is_err());
        assert!(path.join("a.txt").exists());
    }

    #[test]
    fn a_branch_conflicts_with_the_default_one_only_when_both_changed_the_same_lines() {
        let repo = Repo::new();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("b.txt", "mine\n");
        repo.commit("mine");
        repo.git(&["switch", "-q", "main"]);
        repo.write("a.txt", "theirs\n");
        repo.commit("theirs");
        repo.git(&["switch", "-q", "feat/x"]);
        let conflicts = || snapshot(&repo.root()).expect("snapshot").conflicts_with;
        assert_eq!(conflicts(), None);
        repo.write("a.txt", "mine\n");
        repo.commit("same line");
        assert_eq!(conflicts().as_deref(), Some("main"));
    }

    #[test]
    fn conflict_markers_are_not_committed() {
        let repo = Repo::new();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("a.txt", "theirs\n");
        repo.commit("theirs");
        repo.git(&["switch", "-q", "main"]);
        repo.write("a.txt", "mine\n");
        repo.commit("mine");
        assert!(git(&repo.root(), &["cherry-pick", "feat/x"]).is_err());
        let commit = || commit(&repo.root(), "main", "Picked");
        assert!(matches!(commit(), Err(AppError::InvalidInput(_))));
        repo.write("a.txt", "both\n");
        commit().expect("committed");
    }

    #[test]
    fn a_merge_left_halfway_is_told() {
        let repo = Repo::new();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("a.txt", "mine\n");
        repo.commit("mine");
        repo.git(&["switch", "-q", "main"]);
        repo.write("a.txt", "theirs\n");
        repo.commit("theirs");
        assert_eq!(snapshot(&repo.root()).expect("snapshot").operation, None);
        assert!(git(&repo.root(), &["merge", "feat/x"]).is_err());
        let snap = snapshot(&repo.root()).expect("snapshot");
        assert_eq!(snap.operation, Some(GitOperation::Merge));
        assert_eq!(snap.conflicts_with, None);
    }

    #[test]
    fn only_a_branch_rewritten_here_is_force_pushed() {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        publish(&repo.root(), "feat/x").expect("pushed");
        let rewritten = || snapshot(&repo.root()).expect("snapshot").rewritten;
        assert!(!rewritten());
        assert!(force_push(&repo.root(), "feat/x").is_err());

        repo.git(&["commit", "-q", "--amend", "-m", "amended"]);
        assert!(rewritten());
        force_push(&repo.root(), "feat/x").expect("forced");
        assert!(!rewritten());

        // Someone else's commit on origin, which this branch never had.
        let theirs = repo.git(&["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "theirs"]);
        let refspec = format!("{}:refs/heads/feat/x", theirs.trim());
        repo.git(&["push", "-q", "origin", &refspec]);
        repo.git(&["commit", "-q", "--amend", "-m", "again"]);
        assert!(!rewritten());
        assert!(force_push(&repo.root(), "feat/x").is_err());
        assert_eq!(repo.git(&["rev-parse", "origin/feat/x"]), theirs);
    }

    #[test]
    fn tells_what_origin_has_that_the_checkout_lacks() {
        let repo = Repo::new();
        let behind = || snapshot(&repo.root()).expect("snapshot").behind;
        assert_eq!(behind(), 0);
        repo.add_origin();
        assert_eq!(behind(), 0);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["reset", "-q", "--hard", "HEAD~1"]);
        assert_eq!(behind(), 1);
        repo.git(&["switch", "-q", "--detach"]);
        assert_eq!(behind(), 0);
    }

    #[test]
    fn tells_a_head_that_has_what_the_checkout_lacks() {
        let repo = Repo::new();
        let head = || head_sha(&repo.root()).expect("head");
        let newer = |sha: &str| has_newer_commits(&repo.root(), sha);
        let first = head();
        assert!(!newer(&first));
        assert!(newer(&"0".repeat(40)));
        assert!(!newer("--all"));

        repo.write("a.txt", "two\n");
        repo.commit("second");
        let second = head();
        // Behind HEAD, and past it with the commit at hand.
        assert!(!newer(&first));
        repo.git(&["reset", "-q", "--hard", &first]);
        assert!(newer(&second));

        // A rewrite leaves the old one aside.
        repo.git(&["reset", "-q", "--hard", &second]);
        repo.git(&["commit", "-q", "--amend", "-m", "amended"]);
        assert!(!newer(&second));
    }

    #[test]
    fn a_refused_push_fetches_what_moved_without_forcing_over_it() {
        let repo = Repo::new();
        repo.add_origin();
        repo.git(&["switch", "-q", "-c", "feat/x"]);
        repo.write("a.txt", "two\n");
        repo.commit("second");
        publish(&repo.root(), "feat/x").expect("pushed");

        let other = repo.dir.join("other");
        let remote = repo.dir.join("remote.git");
        let paths = [remote.to_string_lossy(), other.to_string_lossy()];
        repo.git(&["clone", "-q", "-b", "feat/x", &paths[0], &paths[1]]);
        let theirs = |args: &[&str]| git(&other, args).expect("git works");
        theirs(&["config", "user.name", "Other"]);
        theirs(&["config", "user.email", "other@example.com"]);
        theirs(&["config", "commit.gpgsign", "false"]);
        let they_push = |message: &str| {
            theirs(&["commit", "-q", "--allow-empty", "-m", message]);
            theirs(&["push", "-q"]);
            theirs(&["rev-parse", "HEAD"])
        };
        let seen = || snapshot(&repo.root()).expect("snapshot");

        let pushed = they_push("theirs");
        repo.write("a.txt", "three\n");
        repo.commit("ours");
        assert_eq!(seen().behind, 0);
        assert!(push(&repo.root(), "feat/x").is_err());
        assert_eq!(seen().behind, 1);
        assert!(!seen().rewritten);
        assert_eq!(repo.git(&["rev-parse", "origin/feat/x"]), pushed);

        // Rewritten here, and origin moves again before the forced push.
        repo.git(&["reset", "-q", "--hard", "origin/feat/x"]);
        repo.git(&["commit", "-q", "--allow-empty", "--amend", "-m", "amended"]);
        assert!(seen().rewritten);
        let pushed = they_push("theirs again");
        assert!(force_push(&repo.root(), "feat/x").is_err());
        assert!(seen().behind > 0);
        assert!(!seen().rewritten);
        // Refused by the app now, and by git's own lease after the fetch.
        assert!(force_push(&repo.root(), "feat/x").is_err());
        let lease = ["push", "--force-with-lease", "--force-if-includes", "origin", "feat/x"];
        assert!(git(&repo.root(), &lease).is_err());
        assert_eq!(git(&remote, &["rev-parse", "feat/x"]).expect("rev"), pushed);
    }

    #[test]
    fn only_leftovers_of_removed_worktrees_are_swept() {
        let repo = Repo::new();
        let dir = repo.dir.join("worktrees");
        let left = dir.join("project").join(format!("{REMOVED_PREFIX}1"));
        let kept = dir.join("project").join("feat-x");
        for folder in [&left, &kept] {
            fs::create_dir_all(folder).expect("folder");
        }
        sweep_removed(&dir);
        assert!(!left.exists());
        assert!(kept.exists());
    }
}
