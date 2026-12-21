//! Pseudo-terminal sessions running the user's login shell in a project root.
//! Output is pushed to a sink callback from a reader thread; no Tauri types here.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use crate::error::{AppError, AppResult};

/// What a session pushes to its sink. The sink returns `false` once nobody listens.
pub enum TerminalOutput {
    Data(Vec<u8>),
    Exit,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct TerminalManager {
    next_id: AtomicU32,
    sessions: Mutex<HashMap<u32, Session>>,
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
    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, HashMap<u32, Session>>> {
        self.sessions
            .lock()
            .map_err(|_| AppError::internal("terminal state poisoned"))
    }

    /// Spawns a login shell in `cwd` and streams its output to `sink` until it exits.
    pub fn open<F>(&self, cwd: &Path, cols: u16, rows: u16, sink: F) -> AppResult<u32>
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

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.lock()?.insert(
            id,
            Session {
                master: pair.master,
                writer,
                child,
            },
        );

        std::thread::Builder::new()
            .name(format!("terminal-{id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if !sink(TerminalOutput::Data(buf[..n].to_vec())) {
                                break;
                            }
                        }
                    }
                }
                sink(TerminalOutput::Exit);
            })
            .map_err(AppError::internal)?;

        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> AppResult<()> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(&id)
            .ok_or_else(|| AppError::NotFound("Terminal not found".into()))?;
        session.writer.write_all(data.as_bytes())?;
        session.writer.flush()?;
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
        if let Some(mut session) = self.lock()?.remove(&id) {
            let _ = session.child.kill();
        }
        Ok(())
    }

    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut session) in sessions.drain() {
                let _ = session.child.kill();
            }
        }
    }
}
