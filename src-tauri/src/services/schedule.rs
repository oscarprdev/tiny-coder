//! When a schedule comes round: a 5-field cron pattern read in an IANA time zone.
//!
//! NOT IMPLEMENTED: it needs a cron parser and the time zone database, and neither crate is in
//! the build yet. Until then every pattern is refused, so no automation can be saved with a
//! schedule that would never run.

use crate::error::{AppError, AppResult};

fn unavailable() -> AppError {
    AppError::InvalidInput("Schedules aren't available in this build yet".into())
}

/// Refuses what is not a schedule that can happen.
pub fn validate(_cron: &str, _timezone: &str) -> AppResult<()> {
    Err(unavailable())
}

/// The first time the schedule comes round after `after` (ms); `None` when it never does or
/// can't be read.
pub fn next_after(_cron: &str, _timezone: &str, _after: i64) -> Option<i64> {
    None
}

/// The next `count` times after `after` (ms).
pub fn upcoming(_cron: &str, _timezone: &str, _after: i64, _count: usize) -> AppResult<Vec<i64>> {
    Err(unavailable())
}

/// The day and time of `at` in the zone, such as "Dec 23, 09:00"; `None` when it can't be told.
pub fn stamp(_timezone: &str, _at: i64) -> Option<String> {
    None
}
