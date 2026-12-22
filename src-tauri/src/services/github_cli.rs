//! The user's local GitHub CLI (`gh`): reuses its sign-in when this build has no OAuth
//! client ID. Plain Rust, no Tauri types.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};
use crate::services::claude::{command, locate_with_login_shell, run_with_timeout, RunError};

const TOKEN_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a token is used before `gh` is asked again.
const TOKEN_FRESH: Duration = Duration::from_secs(5 * 60);
/// The same when it had none.
const RETRY: Duration = Duration::from_secs(15);

/// The `gh` command line tool.
pub struct GithubCli;

impl GithubCli {
    /// Finds `gh`: known install locations first, then the user's login shell,
    /// because an app opened from Finder does not inherit the shell's PATH.
    fn locate(&self) -> Option<PathBuf> {
        let mut candidates = vec![
            PathBuf::from("/opt/homebrew/bin/gh"),
            PathBuf::from("/usr/local/bin/gh"),
        ];
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            candidates.push(home.join(".local/bin/gh"));
        }
        candidates
            .into_iter()
            .find(|p| p.is_file())
            .or_else(|| locate_with_login_shell("gh"))
    }

    /// The token `gh` is signed in to github.com with. Never log it.
    pub fn token(&self) -> AppResult<String> {
        let bin = self.locate().ok_or_else(not_installed)?;
        let mut cmd = command(&bin);
        cmd.args(["auth", "token", "--hostname", "github.com"]);
        match run_with_timeout(cmd, None, TOKEN_TIMEOUT) {
            Ok(stdout) => parse_token(&stdout),
            Err(RunError::Spawn(_)) => Err(not_installed()),
            Err(RunError::TimedOut | RunError::Cancelled) => {
                Err(AppError::Network("GitHub CLI didn't answer. Try again.".into()))
            }
        }
    }
}

fn not_installed() -> AppError {
    AppError::NotFound(
        "GitHub CLI isn't installed. Run `brew install gh`, then `gh auth login`.".into(),
    )
}

/// Reads what `gh auth token` prints: the token alone, or nothing when signed out.
fn parse_token(stdout: &str) -> AppResult<String> {
    let token = stdout.trim();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err(AppError::InvalidInput(
            "GitHub CLI isn't signed in. Run `gh auth login` in a terminal.".into(),
        ));
    }
    Ok(token.to_string())
}

/// The connection through `gh`. The token is only ever in memory: `gh` keeps it, so the app
/// needs no Keychain item of its own.
struct Session {
    connected: bool,
    /// What `gh` last answered and when; `None` inside when it had no token.
    answer: Option<(Instant, Option<String>)>,
}

static SESSION: Mutex<Session> = Mutex::new(Session {
    connected: false,
    answer: None,
});

impl Session {
    /// The token while connected, asking `ask` again once the last answer is old.
    fn token(&mut self, now: Instant, ask: impl FnOnce() -> Option<String>) -> Option<String> {
        if !self.connected {
            return None;
        }
        if let Some((at, answer)) = &self.answer {
            let fresh = if answer.is_some() { TOKEN_FRESH } else { RETRY };
            if now.duration_since(*at) < fresh {
                return answer.clone();
            }
        }
        let answer = ask();
        self.answer = Some((now, answer.clone()));
        answer
    }
}

/// Starts using `gh`'s sign-in, with the token it just gave when there is one.
pub fn connect(token: Option<String>) {
    if let Ok(mut session) = SESSION.lock() {
        session.connected = true;
        session.answer = token.map(|t| (Instant::now(), Some(t)));
    }
}

/// Stops using it. `gh` stays signed in.
pub fn disconnect() {
    if let Ok(mut session) = SESSION.lock() {
        session.connected = false;
        session.answer = None;
    }
}

/// The token to sign requests with, `None` when not connected. It may run `gh`, so it blocks;
/// callers that come together wait for one answer.
pub fn session_token() -> Option<String> {
    SESSION
        .lock()
        .ok()?
        .token(Instant::now(), || GithubCli.token().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_asks_only_while_connected_and_when_the_answer_is_old() {
        let start = Instant::now();
        let token = |t: &str| Some(t.to_string());
        let mut session = Session {
            connected: false,
            answer: None,
        };
        assert_eq!(session.token(start, || panic!("not connected")), None);

        session.connected = true;
        assert_eq!(session.token(start, || token("one")), token("one"));
        let soon = start + TOKEN_FRESH / 2;
        assert_eq!(session.token(soon, || panic!("still fresh")), token("one"));
        let later = start + TOKEN_FRESH;
        assert_eq!(session.token(later, || token("two")), token("two"));

        // Signed out of `gh`: that is remembered for a shorter while.
        let out = later + TOKEN_FRESH;
        assert_eq!(session.token(out, || None), None);
        assert_eq!(session.token(out, || panic!("just asked")), None);
        assert_eq!(session.token(out + RETRY, || token("three")), token("three"));
    }

    #[test]
    fn reads_the_token_without_its_newline() {
        assert_eq!(parse_token("gho_abc123\n").unwrap(), "gho_abc123");
    }

    #[test]
    fn no_output_means_signed_out() {
        for stdout in ["", "\n", "  \n"] {
            let err = parse_token(stdout).unwrap_err();
            assert!(matches!(&err, AppError::InvalidInput(m) if m.contains("gh auth login")));
        }
    }

    #[test]
    fn text_that_is_not_a_token_is_refused_and_not_echoed() {
        let err = parse_token("no oauth token found\n").unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)));
        assert!(!err.to_string().contains("oauth"));
    }
}
