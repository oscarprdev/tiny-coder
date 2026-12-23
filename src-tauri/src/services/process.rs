//! Runs the command line tools the app talks to: the agents' CLIs and `gh`. Finds them, gives them a
//! deadline and a way to be stopped, and hands over what they print line by line.

use std::cmp::Reverse;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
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

/// How often a run looks at its deadline and whether it was stopped.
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
    run(cmd, input, false, deadline, cancel, how, on_line)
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
        TERMINATE,
        on_line,
    );
    answer
}

fn run(
    mut cmd: Command,
    input: Option<&str>,
    keep_open: bool,
    deadline: Deadline,
    cancel: &AtomicBool,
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
    // The deadline is checked between lines, so a silent process still times out.
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            stop(&mut child, how);
            return Err(RunError::Cancelled);
        }
        if since.elapsed() > limit {
            stop(&mut child, how);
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

/// Asks the process and all it started to end, like Ctrl+C in a terminal, and kills what is left.
/// A CLI killed outright leaves the commands it was running behind, still using the machine, and
/// one installed with npm is a script that waits for the real one.
fn stop(child: &mut Child, how: Stop) {
    let group = format!("-{}", child.id());
    let send = |signal: &str| {
        Command::new("/bin/kill")
            .args([signal, "--", &group])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    let asked = send(how.signal);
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
}
