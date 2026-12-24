// Schedules as the form edits them and as the app words them. Pure, so it can be tested with
// `node --test`.

export type Frequency = "hourly" | "daily" | "weekly" | "custom";

export interface Schedule {
  frequency: Frequency;
  minute: number;
  hour: number;
  /** Days of the week of a weekly schedule, 0 is Sunday. */
  days: number[];
  /** The expression of a custom one. */
  cron: string;
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Monday first, as the form and the descriptions list them. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];
export const DEFAULT_SCHEDULE: Schedule = { frequency: "daily", minute: 0, hour: 9, days: [1, 2, 3, 4, 5], cron: "0 9 * * *" };

/** Days go by name, which every parser reads alike; their numbers differ between them. */
export function toCron({ frequency, minute, hour, days, cron }: Schedule): string {
  if (frequency === "hourly") return `${minute} * * * *`;
  if (frequency === "daily") return `${minute} ${hour} * * *`;
  if (frequency === "custom") return cron.trim();
  const names = WEEK.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]!.toLowerCase());
  return `${minute} ${hour} * * ${names.join(",")}`;
}

function within(field: string, max: number): number | null {
  if (!/^\d{1,2}$/.test(field)) return null;
  const n = Number(field);
  return n <= max ? n : null;
}

/** A day of week by number (0 and 7 are Sunday) or name. */
function day(field: string): number | null {
  const named = DAY_NAMES.findIndex((name) => name.toLowerCase() === field.toLowerCase());
  if (named >= 0) return named;
  const n = within(field, 7);
  return n === null ? null : n % 7;
}

/** The days a day of week field lists ("mon,thu", "1-5"), `null` when it says anything else. */
function weekdays(field: string): number[] | null {
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const ends = part.split("-");
    const from = day(ends[0]!);
    const last = ends[1] === undefined ? from : day(ends[1]);
    if (ends.length > 2 || from === null || last === null) return null;
    // "5-7" and "mon-sun" end on Sunday, which is 0 here.
    const to = last < from && last === 0 ? 7 : last;
    if (to < from) return null;
    for (let d = from; d <= to; d++) days.add(d % 7);
  }
  return [...days].sort((a, b) => a - b);
}

/** The form's shape of an expression; what none of its choices can say is custom. */
export function fromCron(cron: string): Schedule {
  const custom: Schedule = { ...DEFAULT_SCHEDULE, frequency: "custom", cron };
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return custom;
  const [m, h, dom, month, dow] = fields as [string, string, string, string, string];
  const minute = within(m, 59);
  if (minute === null || dom !== "*" || month !== "*") return custom;
  if (h === "*") return dow === "*" ? { ...custom, frequency: "hourly", minute } : custom;
  const hour = within(h, 23);
  if (hour === null) return custom;
  if (dow === "*") return { ...custom, frequency: "daily", minute, hour };
  const days = weekdays(dow);
  return days ? { ...custom, frequency: "weekly", minute, hour, days } : custom;
}

const two = (n: number) => String(n).padStart(2, "0");

export const clockOf = (hour: number, minute: number) => `${two(hour)}:${two(minute)}`;

/** A schedule in words; the expression itself when they would not be exact. */
export function describeSchedule(cron: string): string {
  const { frequency, minute, hour, days } = fromCron(cron);
  if (frequency === "custom") return cron.trim();
  if (frequency === "hourly") return `Every hour at :${two(minute)}`;
  const at = `at ${clockOf(hour, minute)}`;
  if (frequency === "daily" || days.length === 7) return `Every day ${at}`;
  if (days.join() === "1,2,3,4,5") return `Weekdays ${at}`;
  return `${listed(days)} ${at}`;
}

/** The n of a step that stays even: one that divides what it starts over at. */
function evenStep(field: string, every: number): number | null {
  const n = Number(/^\*\/(\d{1,2})$/.exec(field)?.[1]);
  return n > 0 && n < every && every % n === 0 ? n : null;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** What each month has every year. */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const listed = (days: number[]) => WEEK.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(", ");

/** How often it comes round, in a word or two and without the time; "Custom" when they would not be true. */
export function shortSchedule(cron: string): string {
  const { frequency, days } = fromCron(cron);
  if (frequency === "hourly") return "Hourly";
  if (frequency === "daily" || (frequency === "weekly" && days.length === 7)) return "Daily";
  if (frequency === "weekly") {
    if (days.join() === "1,2,3,4,5") return "Weekdays";
    return days.join() === "0,6" ? "Weekends" : listed(days);
  }
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return "Custom";
  const [m, h, dom, month, dow] = fields as [string, string, string, string, string];
  if (dow !== "*") return "Custom";
  if (dom === "*" && month === "*") {
    const minutes = h === "*" ? evenStep(m, 60) : null;
    if (minutes) return `Every ${minutes}m`;
    const hours = within(m, 59) === null ? null : evenStep(h, 24);
    if (hours) return hours === 1 ? "Hourly" : `Every ${hours}h`;
    return "Custom";
  }
  const date = within(dom, 31);
  if (within(m, 59) === null || within(h, 23) === null || !date) return "Custom";
  // The 29th to the 31st are not in every month.
  if (month === "*") return date <= 28 ? "Monthly" : "Custom";
  const named = MONTH_NAMES.indexOf(month.toLowerCase());
  const monthDays = MONTH_DAYS[named >= 0 ? named : (within(month, 12) ?? 0) - 1];
  return monthDays !== undefined && date <= monthDays ? "Yearly" : "Custom";
}

/** How long until `ms`: "in 3h", "in 2 days", "now". */
export function timeUntil(ms: number, now: number): string {
  const minutes = Math.round((ms - now) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "in 1 day" : `in ${days} days`;
}

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A day and time as the automation's zone has it, naming the zone when it isn't this Mac's. */
export function formatWhen(ms: number, timeZone: string, local: string = localZone()): string {
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  try {
    const when = new Date(ms).toLocaleString([], { ...options, timeZone });
    return timeZone === local ? when : `${when} (${timeZone})`;
  } catch {
    // A zone this system doesn't know: the Mac's time is better than none.
    return new Date(ms).toLocaleString([], options);
  }
}
