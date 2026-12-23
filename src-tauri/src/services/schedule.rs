//! When a schedule comes round: a 5-field cron pattern read in an IANA time zone, whose data is
//! macOS's own.

use croner::parser::{CronParser, FixedTimeRule, Seconds, Year};
use croner::Cron;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime};

use crate::error::{AppError, AppResult};

fn parse(cron: &str) -> AppResult<Cron> {
    CronParser::builder()
        .seconds(Seconds::Disallowed)
        .year(Year::Disallowed)
        // A set hour the clocks skip runs right after, and one they repeat runs once.
        .fixed_time_rule(FixedTimeRule::NoWildcard)
        .build()
        .parse(cron)
        .map_err(|_| {
            AppError::InvalidInput(
                "Enter five fields: minute, hour, day of month, month and day of week".into(),
            )
        })
}

fn zone(timezone: &str) -> AppResult<TimeZone> {
    TimeZone::get(timezone)
        .map_err(|_| AppError::InvalidInput(format!("Unknown time zone: {timezone}")))
}

fn at(ms: i64, zone: TimeZone) -> Option<ZonedDateTime> {
    let timestamp = Timestamp::from_millisecond(ms).ok()?;
    Some(ZonedDateTime::new(timestamp, zone))
}

/// Refuses what is not a schedule that can happen.
pub fn validate(cron: &str, timezone: &str) -> AppResult<()> {
    upcoming(cron, timezone, Timestamp::now().as_millisecond(), 1).map(|_| ())
}

/// The first time the schedule comes round after `after` (ms); `None` when it never does or
/// can't be read.
pub fn next_after(cron: &str, timezone: &str, after: i64) -> Option<i64> {
    let times = upcoming(cron, timezone, after, 1).ok()?;
    times.first().copied()
}

/// The next `count` times after `after` (ms), at least one.
pub fn upcoming(cron: &str, timezone: &str, after: i64, count: usize) -> AppResult<Vec<i64>> {
    let (cron, zone) = (parse(cron)?, zone(timezone)?);
    let start = at(after, zone)
        .ok_or_else(|| AppError::InvalidInput("That time is out of range".into()))?;
    let times: Vec<i64> = cron
        .iter_after(start)
        .take(count)
        .map(|time| time.timestamp().as_millisecond())
        .collect();
    if times.is_empty() {
        return Err(AppError::InvalidInput(
            "That day never comes. Pick another date".into(),
        ));
    }
    Ok(times)
}

/// The day and time of `at_ms` in the zone, such as "Dec 23, 09:00"; `None` when it can't be told.
pub fn stamp(timezone: &str, at_ms: i64) -> Option<String> {
    let time = at(at_ms, zone(timezone).ok()?)?;
    Some(time.strftime("%b %-d, %H:%M").to_string())
}
