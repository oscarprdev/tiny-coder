//! Watches a checkout, so its changes are read again as they happen. Plain Rust, no Tauri types.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::{AppError, AppResult};
use crate::services::git;

/// How long nothing has to happen for what did to be reported.
const QUIET: Duration = Duration::from_millis(250);
/// The longest a change waits while more keep coming.
const MAX_WAIT: Duration = Duration::from_secs(1);
/// Past this many files their folders are asked about instead: git looks each path up on its own.
const MANY_FILES: usize = 500;

/// The folders a checkout changes in, canonical.
struct Places {
    root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
}

/// Something that happened in them and may change what git says.
#[derive(Debug, PartialEq)]
enum Signal {
    /// What git keeps: HEAD, the index, the refs, the config. Or events that were lost.
    State,
    /// A path of the working tree, relative to the root.
    File(PathBuf),
}

impl Places {
    fn of(root: &Path) -> AppResult<Self> {
        let dirs = git::git_dirs(root)?;
        Ok(Places {
            root: root.canonicalize()?,
            git_dir: dirs.git,
            common_dir: dirs.common,
        })
    }

    /// The folders to watch: none of them is inside another.
    fn folders(&self) -> Vec<PathBuf> {
        let mut folders: Vec<PathBuf> = Vec::new();
        for folder in [&self.root, &self.common_dir, &self.git_dir] {
            if !folders.iter().any(|outer| folder.starts_with(outer)) {
                folders.push(folder.clone());
            }
        }
        folders
    }

    fn signal(&self, path: &Path) -> Option<Signal> {
        let own = path.strip_prefix(&self.git_dir).ok();
        let shared = path.strip_prefix(&self.common_dir).ok();
        if own.is_some() || shared.is_some() {
            // Of git's folders only these say something: not the objects, the logs, the locks,
            // nor another worktree's HEAD and index.
            let kept = starts_with_any(own, &["HEAD", "index", "config.worktree", "refs", "reftable"])
                || starts_with_any(shared, &["refs", "packed-refs", "config", "info", "reftable"]);
            let lock = path.extension().is_some_and(|e| e == "lock");
            return (kept && !lock).then_some(Signal::State);
        }
        let file = path.strip_prefix(&self.root).ok()?;
        let in_git = file.components().any(|part| part.as_os_str() == ".git");
        (!file.as_os_str().is_empty() && !in_git).then(|| Signal::File(file.to_path_buf()))
    }
}

fn starts_with_any(path: Option<&Path>, names: &[&str]) -> bool {
    path.and_then(|path| path.components().next())
        .is_some_and(|first| names.iter().any(|name| first.as_os_str() == *name))
}

/// The signals that arrived together.
#[derive(Debug, Default)]
struct Batch {
    state: bool,
    files: HashSet<PathBuf>,
}

impl Batch {
    fn add(&mut self, signal: Signal) {
        match signal {
            // Then the files make no difference.
            Signal::State => {
                self.state = true;
                self.files.clear();
            }
            Signal::File(path) if !self.state => {
                self.files.insert(path);
            }
            Signal::File(_) => {}
        }
    }

    /// Whether git may say something else now: not when all that changed is ignored.
    fn matters(&self, root: &Path) -> bool {
        if self.state {
            return true;
        }
        let paths: HashSet<&Path> = if self.files.len() > MANY_FILES {
            self.files.iter().filter_map(|file| file.parent()).collect()
        } else {
            self.files.iter().map(PathBuf::as_path).collect()
        };
        !git::all_ignored(root, &paths.into_iter().collect::<Vec<_>>())
    }
}

/// Waits for something to happen, then for it to calm down, for `max_wait` at most. `None` once
/// the watch is gone.
fn next_batch(signals: &Receiver<Signal>, quiet: Duration, max_wait: Duration) -> Option<Batch> {
    let mut batch = Batch::default();
    batch.add(signals.recv().ok()?);
    let deadline = Instant::now() + max_wait;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Some(batch);
        }
        match signals.recv_timeout(quiet.min(left)) {
            Ok(signal) => batch.add(signal),
            Err(RecvTimeoutError::Timeout) => return Some(batch),
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

/// A running watch. Dropping it stops it, and ends the thread that reports.
pub struct Watch {
    _watcher: RecommendedWatcher,
}

/// Calls `on_change` when the changes of the checkout at `root` may have: an edit, or what moves
/// its branch or its index. Calls come at most one at a time, from a thread of the watch.
pub fn watch(root: &Path, on_change: impl Fn() + Send + 'static) -> AppResult<Watch> {
    let places = Places::of(root)?;
    let folders = places.folders();
    let root = places.root.clone();
    let (send, signals) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // Sending only fails once the watch is over.
        match event {
            Ok(event) if event.need_rescan() => {
                let _ = send.send(Signal::State);
            }
            Ok(event) if !matches!(event.kind, EventKind::Access(_)) => {
                for signal in event.paths.iter().filter_map(|path| places.signal(path)) {
                    let _ = send.send(signal);
                }
            }
            Ok(_) => {}
            Err(error) => {
                log::warn!("watching a checkout: {error}");
                let _ = send.send(Signal::State);
            }
        }
    })
    .map_err(AppError::internal)?;
    for folder in folders {
        watcher
            .watch(&folder, RecursiveMode::Recursive)
            .map_err(AppError::internal)?;
    }
    thread::spawn(move || {
        while let Some(batch) = next_batch(&signals, QUIET, MAX_WAIT) {
            if batch.matters(&root) {
                on_change();
            }
        }
    });
    Ok(Watch { _watcher: watcher })
}

/// The one checkout being watched: the folder on screen.
#[derive(Default)]
pub struct GitWatcher(Mutex<Option<Watch>>);

impl GitWatcher {
    /// Watches `root` instead of what it watched before, which stops also when this fails.
    pub fn watch(&self, root: &Path, on_change: impl Fn() + Send + 'static) -> AppResult<()> {
        self.stop();
        let next = watch(root, on_change)?;
        *self.lock() = Some(next);
        Ok(())
    }

    pub fn stop(&self) {
        let old = self.lock().take();
        drop(old);
    }

    fn lock(&self) -> MutexGuard<'_, Option<Watch>> {
        // A slot has no invariant a panic could break, so a poisoned lock is still usable.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::mpsc::{self, RecvTimeoutError};
    use std::thread;
    use std::time::Instant;

    use super::*;
    use crate::error::AppError;
    use crate::services::git::tests::Repo;

    fn places(root: &str, git_dir: &str, common_dir: &str) -> Places {
        Places {
            root: root.into(),
            git_dir: git_dir.into(),
            common_dir: common_dir.into(),
        }
    }

    fn file(path: &str) -> Option<Signal> {
        Some(Signal::File(path.into()))
    }

    #[test]
    fn a_checkouts_own_git_folder_tells_of_what_git_keeps() {
        let places = places("/r", "/r/.git", "/r/.git");
        let signal = |path: &str| places.signal(Path::new(path));
        for path in [
            "HEAD",
            "index",
            "refs/heads/main",
            "refs/remotes/origin/main",
            "packed-refs",
            "config",
            "info/exclude",
            "reftable/tables.list",
        ] {
            assert_eq!(signal(&format!("/r/.git/{path}")), Some(Signal::State), "{path}");
        }
        for path in [
            "",
            "index.lock",
            "refs/heads/main.lock",
            "objects/ab/cdef",
            "logs/HEAD",
            "COMMIT_EDITMSG",
            "worktrees/other/HEAD",
        ] {
            assert_eq!(signal(&format!("/r/.git/{path}")), None, "{path}");
        }
    }

    #[test]
    fn the_working_tree_tells_of_its_files() {
        let places = places("/r", "/r/.git", "/r/.git");
        let signal = |path: &str| places.signal(Path::new(path));
        assert_eq!(signal("/r/src/a.rs"), file("src/a.rs"));
        // A lock file of the project is a file like any other: git's own are in its folder.
        assert_eq!(signal("/r/Cargo.lock"), file("Cargo.lock"));
        assert_eq!(signal("/r/.gitignore"), file(".gitignore"));
        assert_eq!(signal("/r"), None);
        assert_eq!(signal("/r/sub/.git/index"), None);
        assert_eq!(signal("/elsewhere/a.rs"), None);
    }

    #[test]
    fn a_worktree_hears_its_own_head_and_the_shared_refs() {
        let places = places("/w", "/r/.git/worktrees/w", "/r/.git");
        let signal = |path: &str| places.signal(Path::new(path));
        assert_eq!(signal("/r/.git/worktrees/w/HEAD"), Some(Signal::State));
        assert_eq!(signal("/r/.git/worktrees/w/index"), Some(Signal::State));
        assert_eq!(signal("/r/.git/refs/heads/w"), Some(Signal::State));
        assert_eq!(signal("/r/.git/packed-refs"), Some(Signal::State));
        // The main checkout's and another worktree's are not this one's.
        assert_eq!(signal("/r/.git/index"), None);
        assert_eq!(signal("/r/.git/HEAD"), None);
        assert_eq!(signal("/r/.git/worktrees/other/index"), None);
        // The file that points at the git folder.
        assert_eq!(signal("/w/.git"), None);
        assert_eq!(signal("/w/a.txt"), file("a.txt"));
    }

    const QUIET: Duration = Duration::from_millis(40);

    #[test]
    fn a_batch_ends_once_nothing_more_happens() {
        let (send, signals) = mpsc::channel();
        send.send(Signal::File("a".into())).expect("sent");
        send.send(Signal::File("a".into())).expect("sent");
        send.send(Signal::State).expect("sent");
        let batch = next_batch(&signals, QUIET, Duration::from_secs(5)).expect("batch");
        assert!(batch.state);
    }

    #[test]
    fn a_stream_that_never_stops_still_ends_a_batch() {
        let (send, signals) = mpsc::channel();
        let writer = thread::spawn(move || {
            while send.send(Signal::File("a".into())).is_ok() {
                thread::sleep(Duration::from_millis(5));
            }
        });
        let started = Instant::now();
        let batch = next_batch(&signals, QUIET, Duration::from_millis(200)).expect("batch");
        assert_eq!(batch.files.len(), 1);
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(signals);
        writer.join().expect("writer");
    }

    #[test]
    fn a_stopped_watch_reports_nothing_more() {
        let (send, signals) = mpsc::channel::<Signal>();
        send.send(Signal::State).expect("sent");
        drop(send);
        assert!(next_batch(&signals, QUIET, Duration::from_secs(5)).is_none());
    }

    #[test]
    fn many_files_are_asked_about_by_their_folders() {
        let repo = Repo::new();
        repo.write(".gitignore", "target/\n");
        let mut batch = Batch::default();
        for i in 0..=MANY_FILES {
            batch.add(Signal::File(format!("target/debug/{i}").into()));
        }
        assert!(!batch.matters(&repo.root()));
        batch.add(Signal::File("src/a.rs".into()));
        assert!(batch.matters(&repo.root()));
    }

    // What follows watches real folders, through FSEvents.

    fn watched(root: &Path) -> (Watch, mpsc::Receiver<()>) {
        let (send, changes) = mpsc::channel();
        let watch = watch(root, move || {
            let _ = send.send(());
        })
        .expect("watching");
        // What the setup wrote may still be on its way.
        settle(&changes);
        (watch, changes)
    }

    fn settle(changes: &mpsc::Receiver<()>) {
        while changes.recv_timeout(Duration::from_millis(1500)).is_ok() {}
    }

    fn assert_change(changes: &mpsc::Receiver<()>, after: &str) {
        assert!(changes.recv_timeout(Duration::from_secs(10)).is_ok(), "no change after {after}");
        settle(changes);
    }

    #[test]
    fn edits_staging_and_commits_are_reported() {
        let repo = Repo::new();
        let (_watch, changes) = watched(&repo.root());
        repo.write("a.txt", "two\n");
        assert_change(&changes, "an edit");
        repo.git(&["add", "a.txt"]);
        assert_change(&changes, "staging");
        repo.git(&["commit", "-q", "-m", "second"]);
        assert_change(&changes, "a commit");
        repo.git(&["switch", "-q", "-c", "other"]);
        assert_change(&changes, "a new branch");
    }

    #[test]
    fn ignored_files_are_not_reported() {
        let repo = Repo::new();
        repo.write(".gitignore", "target/\n*.log\n");
        repo.commit("ignore");
        let (_watch, changes) = watched(&repo.root());
        fs::create_dir_all(repo.root().join("target/debug")).expect("dir");
        repo.write("target/debug/out", "x");
        repo.write("build.log", "x");
        assert!(changes.recv_timeout(Duration::from_secs(3)).is_err());
        repo.write("a.txt", "two\n");
        assert_change(&changes, "an edit");
    }

    #[test]
    fn a_worktree_and_a_subfolder_hear_their_commits() {
        let repo = Repo::new();
        fs::create_dir(repo.root().join("app")).expect("dir");
        repo.write("app/b.txt", "one\n");
        repo.commit("app");
        let tree = repo.root().with_file_name("tree");
        repo.git(&["worktree", "add", "-q", "-b", "side", &tree.to_string_lossy()]);
        for root in [tree.clone(), repo.root().join("app")] {
            let (_watch, changes) = watched(&root);
            let in_root = |args: &[&str]| {
                let dir = root.to_string_lossy().to_string();
                repo.git(&[&["-C", &dir], args].concat());
            };
            in_root(&["commit", "-q", "--allow-empty", "-m", "empty"]);
            assert_change(&changes, "a commit");
            fs::write(root.join("new.txt"), "x").expect("file written");
            assert_change(&changes, "a new file");
            in_root(&["add", "new.txt"]);
            assert_change(&changes, "staging");
        }
    }

    #[test]
    fn a_folder_without_git_is_not_watched() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-watch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        let result = watch(&dir, || {});
        let _ = fs::remove_dir_all(&dir);
        assert!(matches!(result, Err(AppError::NotGitRepo)));
    }

    #[test]
    fn watching_another_folder_or_stopping_ends_the_one_before() {
        let (first, second) = (Repo::new(), Repo::new());
        let watcher = GitWatcher::default();
        let watch_into = |repo: &Repo| {
            let (send, changes) = mpsc::channel::<()>();
            watcher
                .watch(&repo.root(), move || {
                    let _ = send.send(());
                })
                .expect("watching");
            changes
        };
        // Its callback is dropped, which closes the channel.
        let ended = |changes: &mpsc::Receiver<()>| loop {
            match changes.recv_timeout(Duration::from_secs(10)) {
                Ok(()) => continue,
                Err(e) => break e == RecvTimeoutError::Disconnected,
            }
        };
        let old = watch_into(&first);
        let new = watch_into(&second);
        assert!(ended(&old));
        watcher.stop();
        assert!(ended(&new));
    }
}
