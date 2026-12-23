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

#[cfg(test)]
mod tests {
    use super::*;

    const MADRID: &str = "Europe/Madrid";

    fn ms(instant: &str) -> i64 {
        instant.parse::<Timestamp>().unwrap().as_millisecond()
    }

    fn next(cron: &str, zone: &str, after: &str) -> String {
        let at = next_after(cron, zone, ms(after)).unwrap();
        Timestamp::from_millisecond(at).unwrap().to_string()
    }

    #[test]
    fn reads_the_hour_in_the_zone() {
        let after = "2026-01-05T00:00:00Z";
        assert_eq!(next("0 9 * * *", MADRID, after), "2026-01-05T08:00:00Z");
        assert_eq!(next("0 9 * * *", "Asia/Tokyo", after), "2026-01-06T00:00:00Z");
        // It comes after the given time, never at it.
        assert_eq!(
            next("0 9 * * *", MADRID, "2026-01-05T08:00:00Z"),
            "2026-01-06T08:00:00Z"
        );
    }

    #[test]
    fn takes_days_by_name() {
        // The 5th of January 2026 is a Monday.
        assert_eq!(
            next("0 9 * * wed,fri", "UTC", "2026-01-05T00:00:00Z"),
            "2026-01-07T09:00:00Z"
        );
    }

    #[test]
    fn an_hour_the_clocks_skip_runs_right_after() {
        // Madrid goes from 02:00 to 03:00 on the 29th of March 2026, at 01:00 UTC.
        let times = upcoming("30 2 * * *", MADRID, ms("2026-03-28T12:00:00Z"), 2).unwrap();
        assert_eq!(times[1], ms("2026-03-30T00:30:00Z"));
        let skipped = times[0];
        assert!((ms("2026-03-29T01:00:00Z")..=ms("2026-03-29T01:30:00Z")).contains(&skipped));
    }

    #[test]
    fn an_hour_the_clocks_repeat_runs_once() {
        // 02:30 comes twice on the 25th of October 2026: at 00:30 and at 01:30 UTC.
        let times = upcoming("30 2 * * *", MADRID, ms("2026-10-24T12:00:00Z"), 2).unwrap();
        assert_eq!(
            times,
            [ms("2026-10-25T00:30:00Z"), ms("2026-10-26T01:30:00Z")]
        );
    }

    #[test]
    fn refuses_what_is_not_a_schedule() {
        for cron in ["", "0 9 * *", "0 0 9 * * *", "61 * * * *", "0 9 30 2 *"] {
            assert!(validate(cron, "UTC").is_err(), "{cron}");
        }
        assert!(validate("0 9 * * *", "Mars/Base").is_err());
        assert!(validate("0 9 * * *", MADRID).is_ok());
    }
}
