//! Google's sign-in for an app on this Mac: the browser comes back to a port of it (loopback, with
//! PKCE). The OAuth client is the user's own, as Google gives the scopes of Gmail and Calendar to
//! no app it hasn't reviewed. Plain Rust, no Tauri types.

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{AppError, AppResult};
use crate::services::device_flow::{post_form, Grant, NoSession, Session};
use crate::services::provider::LoginOutcome;
use crate::services::workspace::new_id;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// How long the browser has to come back.
const LIMIT: Duration = Duration::from_secs(10 * 60);
const TICK: Duration = Duration::from_millis(200);
/// How long a connection may take to say what it wants: browsers open some they don't use.
const READ_LIMIT: Duration = Duration::from_secs(2);
const MAX_REQUEST: usize = 16 * 1024;
/// What Google answers when a sign-in, or the client it was made with, is no longer good.
const GONE: [&str; 3] = ["invalid_grant", "invalid_client", "unauthorized_client"];

const PAGE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Tiny Coder</title>\
    <p style=\"font: 15px system-ui; margin: 48px\">Go back to Tiny Coder to finish.</p>";

/// The user's OAuth client.
#[derive(Clone)]
pub struct Client {
    pub id: String,
    pub secret: String,
}

pub enum Outcome {
    SignedIn(Session),
    /// It ended without a sign-in.
    Ended(LoginOutcome),
}

/// What the browser came back with.
enum Answer {
    Code(String),
    Denied,
}

/// Opens Google's page with `open` and blocks until the user is done there, `cancel` is set or the
/// time is up. The user can leave scopes out, which is refused: the tools need them all.
pub fn sign_in(
    http: &ureq::Agent,
    client: &Client,
    scopes: &[&str],
    cancel: &AtomicBool,
    open: impl FnOnce(&str) -> AppResult<()>,
) -> AppResult<Outcome> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
    // Two random ids each, as a verifier has at least 43 characters.
    let secret = || format!("{}{}", new_id(), new_id());
    let (state, verifier) = (secret(), secret());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let page = Url::parse_with_params(
        AUTH_URL,
        [
            ("client_id", client.id.as_str()),
            ("redirect_uri", &redirect),
            ("response_type", "code"),
            ("scope", &scopes.join(" ")),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
            // Without both it gives no refresh token the second time.
            ("access_type", "offline"),
            ("prompt", "consent"),
        ],
    )
    .map_err(AppError::internal)?;
    open(page.as_str())?;

    let deadline = Instant::now() + LIMIT;
    let code = loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok(Outcome::Ended(LoginOutcome::Cancelled));
        }
        if Instant::now() >= deadline {
            return Ok(Outcome::Ended(LoginOutcome::Expired));
        }
        match listener.accept() {
            Ok((stream, _)) => match answer(stream, &state) {
                Some(Answer::Code(code)) => break code,
                Some(Answer::Denied) => return Ok(Outcome::Ended(LoginOutcome::Denied)),
                None => {}
            },
            Err(e) if e.kind() == ErrorKind::WouldBlock => thread::sleep(TICK),
            Err(e) => return Err(e.into()),
        }
    };
    let form = [
        ("client_id", client.id.as_str()),
        ("client_secret", &client.secret),
        ("code", &code),
        ("code_verifier", &verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", &redirect),
    ];
    let body = post_form(http, "Google", TOKEN_URL, &form)?;
    if body["error"] == "invalid_client" {
        return Err(AppError::InvalidInput(
            "Google didn't take that Client ID and secret".into(),
        ));
    }
    let session = Grant::parse(&body)
        .and_then(Session::of)
        .ok_or_else(|| AppError::Network("Google didn't finish the sign-in. Try again.".into()))?;
    if !granted(&body, scopes) {
        return Err(AppError::InvalidInput(
            "Google wasn't allowed everything it asks for. Try again and leave every box checked."
                .into(),
        ));
    }
    Ok(Outcome::SignedIn(session))
}

/// Renews a sign-in. Google keeps the refresh token, so it only sends a new one now and then.
pub fn refresh(
    http: &ureq::Agent,
    client: &Client,
    session: &Session,
) -> Result<Session, NoSession> {
    let form = [
        ("client_id", client.id.as_str()),
        ("client_secret", &client.secret),
        ("refresh_token", &session.refresh),
        ("grant_type", "refresh_token"),
    ];
    let body = post_form(http, "Google", TOKEN_URL, &form)
        .map_err(|e| NoSession::Unreachable(e.to_string()))?;
    if GONE.iter().any(|error| body["error"] == *error) {
        return Err(NoSession::Expired);
    }
    Grant::parse(&body)
        .and_then(|grant| {
            Session::of(Grant {
                refresh_token: grant.refresh_token.or(Some(session.refresh.clone())),
                ..grant
            })
        })
        .ok_or_else(|| NoSession::Unreachable("Google couldn't renew the sign-in".into()))
}

/// Whether the user allowed all of `scopes`.
fn granted(body: &Value, scopes: &[&str]) -> bool {
    let given: Vec<&str> = body["scope"]
        .as_str()
        .unwrap_or_default()
        .split(' ')
        .collect();
    scopes.iter().all(|scope| given.contains(scope))
}

/// Reads one request of the browser's and answers it. `None` for one that isn't Google's.
fn answer(mut stream: TcpStream, state: &str) -> Option<Answer> {
    // It takes after the listener, which doesn't block.
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(READ_LIMIT)).ok()?;
    stream.set_write_timeout(Some(READ_LIMIT)).ok()?;
    let answer = parse(&first_line(&mut stream)?, state);
    let (status, body) = match answer {
        Some(_) => ("200 OK", PAGE),
        None => ("404 Not Found", ""),
    };
    // The user may have closed the tab: what it said counts anyway.
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    answer
}

fn first_line(stream: &mut TcpStream) -> Option<String> {
    let mut read = Vec::new();
    let mut chunk = [0; 1024];
    loop {
        if let Some(end) = read.iter().position(|b| *b == b'\r') {
            return String::from_utf8(read[..end].to_vec()).ok();
        }
        match stream.read(&mut chunk) {
            Ok(n) if n > 0 && read.len() < MAX_REQUEST => read.extend_from_slice(&chunk[..n]),
            _ => return None,
        }
    }
}

/// `GET /?state=…&code=… HTTP/1.1`, only with the `state` of this sign-in.
fn parse(line: &str, state: &str) -> Option<Answer> {
    let target = line.strip_prefix("GET ")?.split(' ').next()?;
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    let value = |name: &str| {
        let found = url.query_pairs().find(|(key, _)| key == name);
        found.map(|(_, value)| value.into_owned())
    };
    if value("state")? != state {
        return None;
    }
    match value("code") {
        Some(code) => Some(Answer::Code(code)),
        None => value("error").map(|_| Answer::Denied),
    }
}
