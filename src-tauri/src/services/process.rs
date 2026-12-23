//! Runs the command line tools the app talks to: the agents' CLIs and `gh`. Finds them, gives them a
//! deadline and a way to be stopped or paused, and hands over what they print line by line.

use std::cmp::Reverse;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// How a process is asked to end, and how long it gets to do so by itself, so it can stop its own
/// commands. Each CLI listens to its own signal.
#[derive(Clone, Copy)]
pub(crate) struct Stop {
    pub signal: &'static str,
    pub grace: Duration,
}

pub(crate) const TERMINATE: Stop = Stop {
    signal: "-TERM",
    grace: Duration::from_secs(2),
};

/// What Ctrl+C sends.
pub(crate) const INTERRUPT: Stop = Stop {
    signal: "-INT",
    grace: Duration::from_secs(5),
};

/// How many times a freeze looks for what was started while it was at it.
const FREEZE_ROUNDS: usize = 5;

/// What the user asks of a running process: to stand still, or to go on. The run that has the
/// process does it, and says so here.
#[derive(Debug, Default)]
pub struct Pause {
    state: Mutex<PauseState>,
    changed: Condvar,
}

#[derive(Debug, Default)]
struct PauseState {
    wanted: bool,
    /// The process and all it started are standing still.
    frozen: bool,
    /// The run ended: there is nothing left to pause.
    over: bool,
}

impl Pause {
    fn lock(&self) -> MutexGuard<'_, PauseState> {
        // Three flags have no invariant a panic could break.
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Asks for the process to be frozen, or to go on, and waits `limit` at most for it. Returns
    /// whether it is paused. A freeze that did not happen is taken back, so it can't come later.
    pub fn set(&self, paused: bool, limit: Duration) -> bool {
        let mut state = self.lock();
        if state.over {
            return false;
        }
        state.wanted = paused;
        self.changed.notify_all();
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, limit, |s| {
                !s.over && s.wanted == paused && s.frozen != paused
            })
            .unwrap_or_else(|e| e.into_inner());
        if paused && !state.frozen {
            state.wanted = false;
        }
        !state.over && state.wanted && state.frozen
    }

    /// The run is over: nothing is paused, and nobody is left waiting.
    pub fn close(&self) {
        self.lock().over = true;
        self.changed.notify_all();
    }

    fn wanted(&self) -> bool {
        self.lock().wanted
    }

    fn report(&self, frozen: bool) {
        self.lock().frozen = frozen;
        self.changed.notify_all();
    }
}

/// How often a run looks at its deadline and whether it was stopped or paused.
const TICK: Duration = Duration::from_millis(100);

/// Folders of the home folder where node's managers put commands, besides nvm's.
const NODE_DIRS: &[&str] = &[".volta/bin", ".bun/bin", "Library/pnpm", ".npm-global/bin"];

/// Finds the command `name`: first in the folders it is usually in, Homebrew's and `home_dirs`
/// (where its installers put it in the home folder). Then the user's login shell is asked, because
/// an app opened from Finder does not inherit its PATH. That of a shell that only loads nvm when
/// interactive has no `node`, so the folders of node's managers come last.
pub(crate) fn locate(name: &str, home_dirs: &[&str]) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut usual = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = &home {
        usual.extend(home_dirs.iter().map(|dir| home.join(dir)));
    }
    find_in(usual, name)
        .or_else(|| locate_with_login_shell(name))
        .or_else(|| find_in(node_dirs(&home?), name))
}

fn find_in(dirs: Vec<PathBuf>, name: &str) -> Option<PathBuf> {
    dirs.into_iter()
        .map(|dir| dir.join(name))
        .find(|bin| bin.is_file())
}

/// Where node's version and package managers put commands: nvm's newest version first.
fn node_dirs(home: &Path) -> Vec<PathBuf> {
    let versions = fs::read_dir(home.join(".nvm/versions/node"));
    let mut versions: Vec<_> = versions.into_iter().flatten().flatten().collect();
    versions.sort_by_key(|dir| {
        let name = dir.file_name().to_string_lossy().into_owned();
        let numbers = name.trim_start_matches('v').split('.');
        Reverse(numbers.filter_map(|n| n.parse().ok()).collect::<Vec<u32>>())
    });
    let nvm = versions.iter().map(|dir| dir.path().join("bin"));
    nvm.chain(NODE_DIRS.iter().map(|dir| home.join(dir)))
        .collect()
}

fn locate_with_login_shell(name: &str) -> Option<PathBuf> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = Command::new(shell);
    cmd.args(["-l", "-c", &format!("command -v {name}")]);
    let stdout = run_with_timeout(cmd, None, Duration::from_secs(5)).ok()?;
    let path = PathBuf::from(stdout.lines().last()?.trim());
    path.is_file().then_some(path)
}

pub(crate) fn command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    // The CLI may shell out to tools that live in the usual user paths.
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(Path::new(&home).join(".local/bin"));
    }
    // One installed with npm needs the `node` beside it. In those folders it is found anyway, and
    // their order decides which of the user's tools the CLI runs.
    if let Some(own) = bin
        .parent()
        .filter(|own| !dirs.iter().any(|dir| dir == own))
    {
        dirs.insert(0, own.to_path_buf());
    }
    let mut path: Vec<_> = dirs.iter().map(|dir| dir.to_string_lossy()).collect();
    path.push(std::env::var("PATH").unwrap_or_default().into());
    cmd.env("PATH", path.join(":"));
    cmd
}

pub(crate) fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("it exited without an answer")
        .to_string()
}

/// Text without the terminal's colour codes.
pub(crate) fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
        } else if chars.next() == Some('[') {
            // A sequence ends at its first letter.
            chars.find(char::is_ascii_alphabetic);
        }
    }
    out
}

/// How a streamed run ended. Its stdout is gone: each line was handed over as it came.
pub(crate) struct Finished {
    pub stderr: String,
    /// The process exited with status 0.
    pub success: bool,
    /// `None` when a signal ended it.
    pub code: Option<i32>,
}

/// When a run has taken too long.
#[derive(Clone, Copy)]
pub(crate) enum Deadline {
    /// After this long, whatever it is doing.
    Total(Duration),
    /// After this long without a line on stdout.
    Silence(Duration),
}

pub(crate) enum RunError {
    Spawn(std::io::Error),
    TimedOut,
    Cancelled,
}

/// For runs the user cannot stop.
static NEVER: AtomicBool = AtomicBool::new(false);

/// Runs `cmd` with optional stdin and a deadline and returns what it printed.
pub(crate) fn run_with_timeout(
    cmd: Command,
    input: Option<&str>,
    timeout: Duration,
) -> Result<String, RunError> {
    let mut stdout = String::new();
    run_streaming(
        cmd,
        input,
        Deadline::Total(timeout),
        &NEVER,
        TERMINATE,
        |line| stdout.push_str(line),
    )?;
    Ok(stdout)
}

/// Hands each stdout line (newline included) to `on_line` as soon as the process writes it,
/// keeping none of them. Setting `cancel` stops the process, as `how` says.
pub(crate) fn run_streaming(
    cmd: Command,
    input: Option<&str>,
    deadline: Deadline,
    cancel: &AtomicBool,
    how: Stop,
    on_line: impl FnMut(&str),
) -> Result<Finished, RunError> {
    run(cmd, input, false, deadline, cancel, None, how, on_line)
}

/// `run_streaming` for a run the user can also pause: `pause` freezes the process and all it
/// started until it lets them go on. The time they stand still doesn't count towards `deadline`.
pub(crate) fn run_pausable(
    cmd: Command,
    input: Option<&str>,
    deadline: Deadline,
    cancel: &AtomicBool,
    pause: &Pause,
    how: Stop,
    on_line: impl FnMut(&str),
) -> Result<Finished, RunError> {
    run(
        cmd,
        input,
        false,
        deadline,
        cancel,
        Some(pause),
        how,
        on_line,
    )
}

/// Sends `cmd` a request and returns the first answer `parse` reads in its lines, ending the
/// process as soon as it is read. `keep_open`: its stdin doesn't close after the request.
pub(crate) fn ask<T>(
    cmd: Command,
    request: &str,
    keep_open: bool,
    timeout: Duration,
    mut parse: impl FnMut(&str) -> Option<T>,
) -> Option<T> {
    let read = AtomicBool::new(false);
    let mut answer = None;
    let limit = Deadline::Total(timeout);
    let on_line = |line: &str| {
        if answer.is_none() {
            answer = parse(line);
            read.store(answer.is_some(), Ordering::SeqCst);
        }
    };
    // Stopping a run is how it is ended early, so its result is not an error here.
    let _ = run(
        cmd,
        Some(request),
        keep_open,
        limit,
        &read,
        None,
        TERMINATE,
        on_line,
    );
    answer
}

#[allow(clippy::too_many_arguments)]
fn run(
    mut cmd: Command,
    input: Option<&str>,
    keep_open: bool,
    deadline: Deadline,
    cancel: &AtomicBool,
    pause: Option<&Pause>,
    how: Stop,
    mut on_line: impl FnMut(&str),
) -> Result<Finished, RunError> {
    // In a group of its own, so stopping it reaches what it started.
    cmd.process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(RunError::Spawn)?;

    // Every pipe is serviced on its own thread so a full pipe never blocks the child.
    let _stdin = child.stdin.take().map(|mut stdin| {
        let input = input.unwrap_or_default().to_string();
        thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
            // Dropping it closes it: one to keep open stays in the thread's result until the end.
            keep_open.then_some(stdin)
        })
    });
    let (lines, incoming) = mpsc::channel::<String>();
    let stdout_pipe = child.stdout.take();
    thread::spawn(move || {
        let Some(pipe) = stdout_pipe else { return };
        let mut reader = BufReader::new(pipe);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if lines
                        .send(String::from_utf8_lossy(&buf).into_owned())
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });
    let stderr_pipe = child.stderr.take();
    let (errors, stderr) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = errors.send(String::from_utf8_lossy(&buf).into_owned());
    });

    // The clock restarts with each line when only silence counts.
    let mut since = Instant::now();
    let (limit, restarts) = match deadline {
        Deadline::Total(limit) => (limit, false),
        Deadline::Silence(limit) => (limit, true),
    };
    let mut open = true;
    let mut exited = None;
    // Set while paused. However the run ends, dropping it lets the processes go on.
    let mut frozen: Option<Frozen> = None;
    // The deadline is checked between lines, so a silent process still times out.
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            stop(&mut child, how, frozen);
            return Err(RunError::Cancelled);
        }
        if let Some(pause) = pause {
            if !pause.wanted() {
                if let Some(held) = frozen.take() {
                    since = Instant::now()
                        .checked_sub(held.silent)
                        .unwrap_or_else(Instant::now);
                }
            } else if frozen.is_none() && matches!(child.try_wait(), Ok(None)) {
                // One that just exited is left alone.
                frozen = Frozen::new(child.id(), since.elapsed(), pause);
            }
        }
        if frozen.is_none() && since.elapsed() > limit {
            stop(&mut child, how, None);
            return Err(RunError::TimedOut);
        }
        if open {
            match incoming.recv_timeout(TICK) {
                Ok(line) => {
                    on_line(&line);
                    if restarts {
                        since = Instant::now();
                    }
                    continue;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => open = false,
            }
        }
        // It is over once it exited and has nothing more to say. A command it left running can
        // hold its pipes open for as long as it likes, so a quiet tick after the exit counts too.
        match exited {
            Some(status) => break status,
            None => exited = child.try_wait().map_err(RunError::Spawn)?,
        }
        if !open && exited.is_none() {
            thread::sleep(Duration::from_millis(10));
        }
    };
    Ok(Finished {
        stderr: stderr.recv_timeout(TICK).unwrap_or_default(),
        success: status.success(),
        code: status.code(),
    })
}

/// `/bin/kill`, as the standard library only sends SIGKILL. A negative target is a group. False
/// when any of them could not be told.
fn signal(signal: &str, targets: &[String]) -> bool {
    Command::new("/bin/kill")
        .args([signal, "--"])
        .args(targets)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// The processes of `ps -o pid=,ppid=,pgid=` that come from `leader`, itself included: its
/// children, theirs, and those in a group one of them made, as the agents start their commands in
/// groups of their own. Never `me`, the app, nor what is only in its group.
fn family(table: &str, leader: u32, me: u32) -> Vec<u32> {
    let rows: Vec<[u32; 3]> = table
        .lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace().map(|c| c.parse().ok());
            Some([columns.next()??, columns.next()??, columns.next()??])
        })
        .collect();
    let mine = rows.iter().find(|row| row[0] == me).map(|row| row[2]);
    let mut found = vec![leader];
    loop {
        let before = found.len();
        for [pid, parent, group] in &rows {
            let other = *pid <= 1 || *pid == me || Some(*group) == mine;
            if !other && !found.contains(pid) && (found.contains(parent) || found.contains(group)) {
                found.push(*pid);
            }
        }
        if found.len() == before {
            return found;
        }
    }
}

fn process_table() -> Option<String> {
    let out = Command::new("/bin/ps")
        .args(["-A", "-o", "pid=,ppid=,pgid="])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// What a guard runs: it takes note of what gets frozen until it reads `done`, which ends it
/// without a signal. Its input closing first means the app is gone, and it lets them all go on.
const GUARD: &str = r#"
    trap '' HUP INT TERM
    all=
    while read -r line; do
        [ "$line" = done ] && exit 0
        all="$all $line"
    done
    [ -z "$all" ] || kill -CONT -- $all
"#;

/// Lets frozen processes go on when the app can't: killed or crashed, it runs no code of its own,
/// and one in a session of its own would stay stopped for good. A small shell in a group of its
/// own, there only while something is frozen, fed through a pipe only the app holds.
struct Guard {
    child: Child,
    pipe: Option<ChildStdin>,
}

impl Guard {
    fn new() -> Option<Self> {
        let mut child = Command::new("/bin/sh")
            .args(["-c", GUARD])
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let pipe = child.stdin.take();
        Some(Guard { child, pipe })
    }

    fn say(&mut self, line: &str) -> bool {
        let pipe = self.pipe.as_mut();
        pipe.is_some_and(|pipe| writeln!(pipe, "{line}").is_ok())
    }

    /// Told before they are frozen, so none ever is without it knowing. False when it can't be.
    fn watch(&mut self, targets: &[String]) -> bool {
        self.say(&targets.join(" "))
    }

    /// Ends it, once what it watched goes on again.
    fn release(mut self) {
        self.say("done");
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        // Closed first: it ends at the end of its input.
        self.pipe = None;
        let _ = self.child.wait();
    }
}

/// A process and all it started, standing still. Dropping it lets them go on.
struct Frozen<'a> {
    leader: u32,
    /// What was frozen one by one, in the order it was found.
    family: Vec<u32>,
    /// How long it had said nothing when it was frozen.
    silent: Duration,
    pause: &'a Pause,
    /// Taken when it is dropped.
    guard: Option<Guard>,
}

impl<'a> Frozen<'a> {
    /// `None` when not all of it could be found, and then none of it stays frozen.
    fn new(leader: u32, silent: Duration, pause: &'a Pause) -> Option<Self> {
        let mut guard = Guard::new()?;
        let group = [format!("-{leader}")];
        // Its group first, at once, so it starts nothing more while the rest is looked for.
        if !guard.watch(&group) || !signal("-STOP", &group) {
            guard.release();
            return None;
        }
        let mut frozen = Frozen {
            leader,
            family: Vec::new(),
            silent,
            pause,
            guard: Some(guard),
        };
        for _ in 0..FREEZE_ROUNDS {
            let found: Vec<u32> = family(&process_table()?, leader, std::process::id())
                .into_iter()
                .filter(|pid| !frozen.family.contains(pid))
                .collect();
            if found.is_empty() {
                break;
            }
            let more = targets(&found);
            if !frozen.guard.as_mut()?.watch(&more) {
                return None;
            }
            // One that ended meanwhile makes this fail, which changes nothing for the others.
            signal("-STOP", &more);
            frozen.family.extend(found);
        }
        pause.report(true);
        Some(frozen)
    }
}

impl Drop for Frozen<'_> {
    fn drop(&mut self) {
        // What was started goes on before what started it.
        let mut all = targets(&self.family);
        all.reverse();
        all.push(format!("-{}", self.leader));
        signal("-CONT", &all);
        // Only now: should the app die right here, the guard says it again, to no harm.
        if let Some(guard) = self.guard.take() {
            guard.release();
        }
        self.pause.report(false);
    }
}

fn targets(pids: &[u32]) -> Vec<String> {
    pids.iter().map(u32::to_string).collect()
}

/// Asks the process and all it started to end, like Ctrl+C in a terminal, and kills what is left.
/// A CLI killed outright leaves the commands it was running behind, still using the machine, and
/// one installed with npm is a script that waits for the real one. A frozen one is told first and
/// then let go on, so the next thing it does is to end.
fn stop(child: &mut Child, how: Stop, frozen: Option<Frozen>) {
    let group = [format!("-{}", child.id())];
    let send = |name: &str| signal(name, &group);
    let asked = send(how.signal);
    drop(frozen);
    let since = Instant::now();
    while asked && since.elapsed() < how.grace {
        // Signal 0 only says whether any of them is still there.
        if matches!(child.try_wait(), Ok(Some(_))) && !send("-0") {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    send("-KILL");
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_run_reports_each_line_as_it_is_written() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "printf 'one\\ntwo\\n'"]);
        let mut lines = Vec::new();
        let limit = Deadline::Total(Duration::from_secs(5));
        let end = run_streaming(cmd, None, limit, &NEVER, TERMINATE, |l| {
            lines.push(l.to_string())
        })
        .ok()
        .expect("sh runs");
        assert_eq!(lines, ["one\n", "two\n"]);
        assert!(end.success);
    }

    #[test]
    fn a_command_left_running_does_not_hold_the_run() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5 & echo done"]);
        let started = Instant::now();
        let limit = Duration::from_secs(20);
        let out = run_with_timeout(cmd, None, limit).ok();
        assert_eq!(out.as_deref(), Some("done\n"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn a_silence_limit_does_not_end_a_run_that_keeps_writing() {
        let run = |script: &str| {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]);
            let limit = Deadline::Silence(Duration::from_millis(400));
            run_streaming(cmd, None, limit, &NEVER, TERMINATE, |_| {})
        };
        assert!(run("for i in 1 2 3 4 5 6; do echo $i; sleep 0.1; done").is_ok());
        assert!(matches!(run("sleep 5"), Err(RunError::TimedOut)));
    }

    #[test]
    fn a_stopped_run_gets_to_clean_up() {
        let note = std::env::temp_dir().join(format!("tiny-coder-stop-{}", uuid::Uuid::new_v4()));
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            "trap 'echo bye > \"$NOTE\"; exit' TERM; echo ready; while :; do sleep 0.05; done",
        ])
        .env("NOTE", &note);
        let cancel = AtomicBool::new(false);
        let limit = Deadline::Total(Duration::from_secs(10));
        let run = run_streaming(cmd, None, limit, &cancel, TERMINATE, |_| {
            cancel.store(true, Ordering::SeqCst)
        });
        assert!(matches!(run, Err(RunError::Cancelled)));
        assert_eq!(std::fs::read_to_string(&note).unwrap_or_default(), "bye\n");
        let _ = std::fs::remove_file(note);
    }

    #[test]
    fn the_family_of_a_process_has_what_it_started_in_any_group() {
        // pid, ppid, pgid. 10 is the run's, 1 and 5 the app's.
        let table = "
            1 0 1
            5 1 5
            10 5 10
            11 10 10
            12 10 12
            13 12 12
            14 1 12
            15 1 10
            16 14 16
            20 5 20
        ";
        let mut family = family(table, 10, 5);
        family.sort_unstable();
        // 14 lost its parent but is in 12's group; 20 is another run's.
        assert_eq!(family, [10, 11, 12, 13, 14, 15, 16]);
    }

    #[test]
    fn the_family_never_reaches_the_app() {
        // 11 moved into the app's group, which must not bring the app's others along.
        let table = "5 1 5\n10 5 10\n11 10 5\n30 1 5";
        let mut family = family(table, 10, 5);
        family.sort_unstable();
        assert_eq!(family, [10]);
    }

    #[test]
    fn a_pause_nothing_takes_is_taken_back() {
        let pause = Pause::default();
        assert!(!pause.set(true, Duration::from_millis(20)));
        assert!(!pause.wanted());
        pause.close();
        let started = Instant::now();
        assert!(!pause.set(true, Duration::from_secs(5)));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    /// The state `ps` gives the process, empty once it is gone. `T` is stopped.
    fn state(pid: u32) -> String {
        let mut ps = Command::new("/bin/ps");
        ps.args(["-o", "stat=", "-p", &pid.to_string()]);
        let out = ps.output().expect("ps runs").stdout;
        String::from_utf8_lossy(&out).trim().to_string()
    }

    fn wait_until(until: impl Fn() -> bool) {
        let since = Instant::now();
        while !until() {
            assert!(since.elapsed() < Duration::from_secs(10), "never happened");
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Kills what a test started, also when it fails.
    struct KillOnDrop(Vec<u32>);

    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            signal("-KILL", &targets(&self.0));
        }
    }

    #[test]
    fn a_guard_signals_only_when_it_was_not_released() {
        let mut sleeper = Command::new("/bin/sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .expect("sleep starts");
        let pid = sleeper.id();
        let _sleeper = KillOnDrop(vec![pid]);
        let frozen = || {
            let mut guard = Guard::new().expect("a shell");
            assert!(guard.watch(&targets(&[pid])));
            assert!(signal("-STOP", &targets(&[pid])));
            guard
        };
        // Released, it is over once this returns, and said nothing.
        frozen().release();
        assert!(state(pid).starts_with('T'));
        // Its input closing by itself, as when the app dies.
        drop(frozen());
        wait_until(|| !state(pid).starts_with('T'));
        let _ = sleeper.kill();
        let _ = sleeper.wait();
    }

    const STAND_IN: &str = "TINY_CODER_STAND_IN";

    /// A CLI with a command in a session of its own, as Claude Code starts them. Each says its pid.
    const WITH_A_SESSION: &str = r#"
        /usr/bin/perl -MPOSIX -e '$| = 1; POSIX::setsid(); print "$$\n"; sleep 30' &
        echo $$
        wait
    "#;

    /// What the test below runs as the app: pauses a run, says which processes are frozen and
    /// waits to be killed.
    fn stand_in(note: &Path) {
        let (cancel, pause) = (AtomicBool::new(false), Pause::default());
        let (pids, started) = mpsc::channel::<u32>();
        thread::scope(|scope| {
            scope.spawn(|| {
                let mut cmd = Command::new("/bin/sh");
                cmd.args(["-c", WITH_A_SESSION]);
                let limit = Deadline::Total(Duration::from_secs(30));
                let _ = run_pausable(cmd, None, limit, &cancel, &pause, TERMINATE, |line| {
                    pids.send(line.trim().parse().expect("a pid"))
                        .expect("read");
                });
            });
            let both: Vec<String> = targets(&[started.recv().unwrap(), started.recv().unwrap()]);
            assert!(pause.set(true, Duration::from_secs(5)));
            let part = note.with_extension("part");
            fs::write(&part, both.join(" ")).expect("written");
            fs::rename(part, note).expect("renamed");
            // Only reached if nobody kills it.
            thread::sleep(Duration::from_secs(20));
            cancel.store(true, Ordering::SeqCst);
        });
    }

    #[test]
    fn a_killed_app_leaves_nothing_frozen() {
        if let Some(note) = std::env::var_os(STAND_IN) {
            return stand_in(Path::new(&note));
        }
        let note = std::env::temp_dir().join(format!("tiny-coder-app-{}", uuid::Uuid::new_v4()));
        let (_, module) = module_path!().split_once("::").expect("in a crate");
        let mut app = Command::new(std::env::current_exe().expect("the tests"))
            .args([
                "--exact",
                &format!("{module}::a_killed_app_leaves_nothing_frozen"),
            ])
            .env(STAND_IN, &note)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("the stand-in starts");
        let _app = KillOnDrop(vec![app.id()]);
        wait_until(|| note.exists());
        let frozen: Vec<u32> = fs::read_to_string(&note)
            .expect("pids")
            .split_whitespace()
            .map(|pid| pid.parse().expect("a pid"))
            .collect();
        let _frozen = KillOnDrop(frozen.clone());
        assert_eq!(frozen.len(), 2);
        assert!(frozen.iter().all(|&pid| state(pid).starts_with('T')));

        app.kill().expect("killed");
        app.wait().expect("reaped");
        wait_until(|| frozen.iter().all(|&pid| !state(pid).starts_with('T')));
        let _ = fs::remove_file(note);
    }
}
