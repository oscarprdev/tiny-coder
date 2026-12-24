use serde::{ser::SerializeStruct, Serialize, Serializer};

/// The single error type every command returns. It serializes as
/// `{ kind, message }` so the frontend can branch on `kind`.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    InvalidInput(String),
    #[error("This folder is not a git repository")]
    NotGitRepo,
    /// A git command failed; the message is git's own stderr, which is safe and useful to show.
    #[error("{0}")]
    Git(String),
    /// Git refused because the work would be lost; the same call with `force` goes through.
    #[error("{0}")]
    NeedsForce(String),
    /// A remote service could not be reached or refused; the message is safe to show.
    #[error("{0}")]
    Network(String),
    /// A service's request limit is used up; the message says when to try again.
    #[error("{0}")]
    RateLimited(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[error("{0}")]
    Internal(String),
}

impl AppError {
    pub fn internal(e: impl std::fmt::Display) -> Self {
        AppError::Internal(e.to_string())
    }

    /// What the user may be told: an internal error's detail only goes to the log.
    pub fn public_message(&self) -> String {
        match self {
            AppError::Io(_) | AppError::Json(_) | AppError::Tauri(_) | AppError::Internal(_) => {
                "Something went wrong".into()
            }
            said => said.to_string(),
        }
    }

    /// What to say of a read that failed: `message`, unless the error says when to try again.
    pub fn read_failure(self, message: &str) -> Self {
        match self {
            AppError::RateLimited(_) => self,
            _ => AppError::Network(message.into()),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (kind, message) = match self {
            AppError::NotFound(m) => ("notFound", m.clone()),
            AppError::InvalidInput(m) => ("invalidInput", m.clone()),
            AppError::NotGitRepo => ("notGitRepo", self.to_string()),
            AppError::Git(m) => ("git", m.clone()),
            AppError::NeedsForce(m) => ("needsForce", m.clone()),
            AppError::Network(m) | AppError::RateLimited(m) => ("network", m.clone()),
            internal => {
                log::error!("internal command error: {internal:?}");
                ("internal", "Something went wrong".to_string())
            }
        };
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("kind", kind)?;
        s.serialize_field("message", &message)?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
