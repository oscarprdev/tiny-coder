//! Keys of the services the app connects to, kept in the macOS Keychain through
//! `/usr/bin/security`: an app that is only ad-hoc signed would be asked for the Mac's password
//! after every update if it opened the Keychain itself. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::services::process::{run_streaming, Deadline, Finished, TERMINATE};

pub const SECURITY: &str = "/usr/bin/security";
pub const SERVICE: &str = "dev.oscarperez.tinycoder";
/// A locked Keychain asks for the user's password, which takes a while to type.
const TIMEOUT: Duration = Duration::from_secs(60);
/// `security` exits with this when there is no such item.
const NOT_FOUND: i32 = 44;
/// Google's tokens may be 2048 characters long. `security -i` reads lines of 4096.
const MAX_KEY: usize = 3500;

/// Where keys are kept, by the caller's name for each one, such as `gitlab:gitlab.com`.
pub trait Secrets: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    fn set(&self, account: &str, secret: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
}

/// Whether `text` can be a key or its name: printable ASCII without spaces, quotes or
/// backslashes, which would change the command `security` reads.
pub fn check_key(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= MAX_KEY
        && text
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'\'' | b'\\'))
}

/// The login Keychain. What is read is kept in memory for the rest of the launch.
#[derive(Default)]
pub struct Keychain {
    /// Also the lock: two writes of `security` at once can lose one.
    seen: Mutex<HashMap<String, Option<String>>>,
}

impl Keychain {
    fn lock(&self) -> AppResult<MutexGuard<'_, HashMap<String, Option<String>>>> {
        self.seen
            .lock()
            .map_err(|_| AppError::internal("keychain state poisoned"))
    }
}

impl Secrets for Keychain {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        checked(account)?;
        let mut seen = self.lock()?;
        if let Some(secret) = seen.get(account) {
            return Ok(secret.clone());
        }
        let secret = find(account)?;
        seen.insert(account.to_string(), secret.clone());
        Ok(secret)
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        checked(account)?;
        checked(secret)?;
        let mut seen = self.lock()?;
        seen.remove(account);
        // On stdin, so the key is never an argument other processes could read.
        let line = format!("add-generic-password -U -s {SERVICE} -a {account} -w {secret}\n");
        security(&["-i"], Some(&line))?;
        // `security -i` exits 0 also when it failed.
        if find(account)?.as_deref() != Some(secret) {
            return Err(failed());
        }
        seen.insert(account.to_string(), Some(secret.to_string()));
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        checked(account)?;
        let mut seen = self.lock()?;
        seen.remove(account);
        let args = ["delete-generic-password", "-s", SERVICE, "-a", account];
        let (end, _) = security(&args, None)?;
        if !end.success && end.code != Some(NOT_FOUND) {
            return Err(failed());
        }
        seen.insert(account.to_string(), None);
        Ok(())
    }
}

fn checked(text: &str) -> AppResult<()> {
    if check_key(text) {
        Ok(())
    } else {
        // Never echoes it: it may be a key.
        Err(AppError::InvalidInput("That isn't a valid key".into()))
    }
}

fn failed() -> AppError {
    AppError::InvalidInput("Couldn't use the Keychain. Unlock it and try again.".into())
}

fn find(account: &str) -> AppResult<Option<String>> {
    let args = ["find-generic-password", "-s", SERVICE, "-a", account, "-w"];
    let (end, stdout) = security(&args, None)?;
    if end.code == Some(NOT_FOUND) {
        return Ok(None);
    }
    if !end.success {
        return Err(failed());
    }
    Ok(Some(stdout.trim_end_matches('\n').to_string()))
}

/// Runs `security`. What it prints may hold a key, so none of it is logged.
fn security(args: &[&str], input: Option<&str>) -> AppResult<(Finished, String)> {
    let mut cmd = Command::new(SECURITY);
    cmd.args(args);
    let mut stdout = String::new();
    let never = AtomicBool::new(false);
    let limit = Deadline::Total(TIMEOUT);
    let end = run_streaming(cmd, input, limit, &never, TERMINATE, |line| {
        stdout.push_str(line)
    })
    .map_err(|_| failed())?;
    Ok((end, stdout))
}

/// Stands in for the Keychain in tests.
#[cfg(test)]
#[allow(dead_code)]
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

#[cfg(test)]
impl Secrets for MemorySecrets {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        let kept = self.0.lock().map_err(AppError::internal)?;
        Ok(kept.get(account).cloned())
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        let mut kept = self.0.lock().map_err(AppError::internal)?;
        kept.insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        self.0.lock().map_err(AppError::internal)?.remove(account);
        Ok(())
    }
}
