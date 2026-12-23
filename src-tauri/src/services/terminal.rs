//! Pseudo-terminal sessions running the user's login shell in a project root.
//! Output is pushed to a sink callback from a reader thread; no Tauri types here.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use crate::error::{AppError, AppResult};

/// Most output handed over at once.
const MAX_BATCH: usize = 64 * 1024;
/// A read this long means the program is printing a lot, so more is about to come.
const BUSY_READ: usize = 512;
/// How long to wait for that. Short enough not to be seen.
const BATCH_WAIT: Duration = Duration::from_millis(3);

/// What a session pushes to its sink. The sink returns `false` once nobody listens.
pub enum TerminalOutput {
    Data(Vec<u8>),
    Exit,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    /// Has its own lock: a program that does not read its input must not hold up the others.
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn Child + Send + Sync>,
}

impl Session {
    /// Ends the shell and collects it. Can take a moment: a shell gets time to leave by itself.
    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

type Sessions = Arc<Mutex<HashMap<u32, Session>>>;

#[derive(Default)]
pub struct TerminalManager {
    next_id: AtomicU32,
    sessions: Sessions,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 500),
        cols: cols.clamp(2, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|s| Path::new(s).is_file())
        .unwrap_or_else(|| "/bin/zsh".to_string())
}

impl TerminalManager {
    fn lock(&self) -> AppResult<MutexGuard<'_, HashMap<u32, Session>>> {
        self.sessions
            .lock()
            .map_err(|_| AppError::internal("terminal state poisoned"))
    }

    /// Spawns a login shell in `cwd` and streams its output to `sink` until it exits. `input` is
    /// typed at its first prompt, for the user to run with Enter.
    pub fn open<F>(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        input: Option<String>,
        sink: F,
    ) -> AppResult<u32>
    where
        F: Fn(TerminalOutput) -> bool + Send + 'static,
    {
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(AppError::internal)?;

        let mut cmd = CommandBuilder::new(user_shell());
        cmd.arg("-l");
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "TinyCoder");
        if std::env::var("LANG").is_err() {
            cmd.env("LANG", "en_US.UTF-8");
        }

        let child = pair.slave.spawn_command(cmd).map_err(AppError::internal)?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(AppError::internal)?;
        let writer = pair.master.take_writer().map_err(AppError::internal)?;
        let writer = Arc::new(Mutex::new(writer));
        let mut input = input.map(|text| (text, writer.clone()));

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.lock()?.insert(
            id,
            Session {
                master: pair.master,
                writer,
                child,
            },
        );

        // Bounded, so a program that prints faster than the chat can show it has to wait.
        let (chunks, incoming) = mpsc::sync_channel::<Vec<u8>>(64);
        thread::Builder::new()
            .name(format!("terminal-{id}-read"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                while let Ok(n @ 1..) = reader.read(&mut buf) {
                    if chunks.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            })
            .map_err(AppError::internal)?;
        let sessions = self.sessions.clone();
        thread::Builder::new()
            .name(format!("terminal-{id}"))
            .spawn(move || {
                while let Some(batch) = next_batch(&incoming) {
                    if !sink(TerminalOutput::Data(batch)) {
                        break;
                    }
                    if let Some((text, writer)) = input.take_if(|_| at_prompt(&sessions, id)) {
                        if let Ok(mut writer) = writer.lock() {
                            let _ = writer.write_all(text.as_bytes());
                        }
                    }
                }
                // The shell is gone: forget it, or it would stay as a zombie until the app quits.
                let ended = sessions.lock().ok().and_then(|mut s| s.remove(&id));
                if let Some(session) = ended {
                    session.end();
                }
                sink(TerminalOutput::Exit);
            })
            .map_err(AppError::internal)?;

        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> AppResult<()> {
        let writer = self
            .lock()?
            .get(&id)
            .map(|session| session.writer.clone())
            .ok_or_else(|| AppError::NotFound("Terminal not found".into()))?;
        let mut writer = writer
            .lock()
            .map_err(|_| AppError::internal("terminal writer poisoned"))?;
        writer.write_all(data.as_bytes())?;
        writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> AppResult<()> {
        let sessions = self.lock()?;
        let session = sessions
            .get(&id)
            .ok_or_else(|| AppError::NotFound("Terminal not found".into()))?;
        session
            .master
            .resize(size(cols, rows))
            .map_err(AppError::internal)
    }

    pub fn close(&self, id: u32) -> AppResult<()> {
        let session = self.lock()?.remove(&id);
        if let Some(session) = session {
            thread::spawn(move || session.end());
        }
        Ok(())
    }

    /// Ends every shell and waits for them, at the same time.
    pub fn close_all(&self) {
        let sessions: Vec<Session> = match self.sessions.lock() {
            Ok(mut sessions) => sessions.drain().map(|(_, session)| session).collect(),
            Err(_) => return,
        };
        thread::scope(|scope| {
            for session in sessions {
                scope.spawn(|| session.end());
            }
        });
    }
}

/// Whether the shell is reading a line: it then gets every key at once and echoes it itself. While
/// its startup files run or ask something, the terminal still does one of the two.
fn at_prompt(sessions: &Sessions, id: u32) -> bool {
    let mode = sessions
        .lock()
        .ok()
        .and_then(|sessions| sessions.get(&id)?.master.get_termios());
    mode.is_some_and(|mode| libc::termios::from(mode).c_lflag & (libc::ICANON | libc::ECHO) == 0)
}

/// The next output, with what follows right behind it: a program that prints a lot does it in
/// small pieces, and each message to the webview has a cost. `None` once the shell is gone.
fn next_batch(incoming: &Receiver<Vec<u8>>) -> Option<Vec<u8>> {
    let mut batch = incoming.recv().ok()?;
    let mut last = batch.len();
    while last >= BUSY_READ && batch.len() < MAX_BATCH {
        let Ok(chunk) = incoming.recv_timeout(BATCH_WAIT) else {
            break;
        };
        last = chunk.len();
        batch.extend(chunk);
    }
    Some(batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_burst_becomes_one_batch_and_typing_does_not_wait() {
        let (tx, rx) = mpsc::sync_channel(8);
        for chunk in [
            vec![b'a'; BUSY_READ],
            vec![b'b'; BUSY_READ],
            b"$ ".to_vec(),
            b"x".to_vec(),
        ] {
            tx.send(chunk).expect("room for it");
        }
        // Full reads bring the next one along; the short one ends the burst.
        assert_eq!(next_batch(&rx).map(|b| b.len()), Some(2 * BUSY_READ + 2));
        assert_eq!(next_batch(&rx), Some(b"x".to_vec()));
        drop(tx);
        assert_eq!(next_batch(&rx), None);
    }
}
