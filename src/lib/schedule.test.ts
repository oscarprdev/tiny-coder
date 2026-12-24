import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCHEDULE, describeSchedule, formatWhen, fromCron, shortSchedule, timeUntil, toCron } from "./schedule.ts";

test("what the form can say comes back the same from its cron", () => {
  for (const cron of ["15 * * * *", "0 9 * * *", "30 18 * * mon", "0 9 * * mon,tue,wed,thu,fri", "5 0 * * sat,sun"]) {
    const schedule = fromCron(cron);
    assert.notEqual(schedule.frequency, "custom", cron);
    assert.equal(toCron(schedule), cron);
  }
});

test("days read by number, name or range, and Sunday is 0 and 7", () => {
  assert.deepEqual(fromCron("0 9 * * 1-5").days, [1, 2, 3, 4, 5]);
  assert.deepEqual(fromCron("0 9 * * FRI-7").days, [0, 5, 6]);
  assert.deepEqual(fromCron("0 9 * * 0,7").days, [0]);
});

test("what no choice of the form says stays custom, as written", () => {
  for (const cron of ["*/5 * * * *", "0 9 1 * *", "0 9 * 6 *", "0 9,18 * * *", "0 9 * * 5-1", "60 * * * *", "0 9 * *", "nonsense"]) {
    assert.equal(fromCron(cron).frequency, "custom", cron);
    assert.equal(toCron(fromCron(cron)), cron);
    assert.equal(describeSchedule(cron), cron);
  }
});

test("a schedule in words", () => {
  assert.equal(describeSchedule(toCron(DEFAULT_SCHEDULE)), "Every day at 09:00");
  assert.equal(describeSchedule("5 * * * *"), "Every hour at :05");
  assert.equal(describeSchedule("0 9 * * 1-5"), "Weekdays at 09:00");
  assert.equal(describeSchedule("30 8 * * sun,mon"), "Mon, Sun at 08:30");
  assert.equal(describeSchedule("0 0 * * mon-sun"), "Every day at 00:00");
});

test("a schedule in a word or two, without the time", () => {
  const short = {
    "5 * * * *": "Hourly",
    "0 9 * * *": "Daily",
    "0 9 * * mon-sun": "Daily",
    "0 9 * * 1-5": "Weekdays",
    "0 9 * * sun,sat": "Weekends",
    "0 9 * * mon": "Mon",
    "30 8 * * thu,sun,mon": "Mon, Thu, Sun",
    "0 9 1 * *": "Monthly",
    "0 9 28 * *": "Monthly",
    "0 9 1 6 *": "Yearly",
    "0 9 31 DEC *": "Yearly",
    "*/15 * * * *": "Every 15m",
    "0 */2 * * *": "Every 2h",
    "0 */1 * * *": "Hourly",
  };
  for (const [cron, words] of Object.entries(short)) assert.equal(shortSchedule(cron), words, cron);
});

test("what a word can't say truly is custom", () => {
  for (const cron of [
    "*/7 * * * *", // starts over each hour
    "*/90 * * * *",
    "0 */5 * * *", // starts over each day
    "*/15 */2 * * *",
    "*/15 9 * * *",
    "*/15 * * * mon",
    "0 9 31 * *", // not every month has it
    "0 9 29 2 *", // nor every year
    "0 9 31 4 *",
    "0 9 1 * mon",
    "0 9 * 6 *",
    "0 9 1,15 * *",
    "0 9 1 6,12 *",
    "0 9,18 * * *",
    "nonsense",
  ]) {
    assert.equal(shortSchedule(cron), "Custom", cron);
  }
});

test("how long until a run", () => {
  assert.equal(timeUntil(20_000, 0), "now");
  assert.equal(timeUntil(59 * 60_000, 0), "in 59m");
  assert.equal(timeUntil(3 * 3_600_000, 0), "in 3h");
  assert.equal(timeUntil(24 * 3_600_000, 0), "in 1 day");
  assert.equal(timeUntil(48 * 3_600_000, 0), "in 2 days");
});

test("another zone than the Mac's is named", () => {
  const ms = Date.UTC(2026, 0, 5, 12);
  assert.match(formatWhen(ms, "Asia/Tokyo", "Europe/Madrid"), /\(Asia\/Tokyo\)$/);
  assert.doesNotMatch(formatWhen(ms, "Asia/Tokyo", "Asia/Tokyo"), /\(/);
});
