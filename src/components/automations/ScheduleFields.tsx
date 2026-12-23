import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { previewSchedule } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { clockOf, DAY_NAMES, formatWhen, localZone, toCron, WEEK, type Frequency, type Schedule } from "../../lib/schedule";
import { MenuItem } from "../ui/Menu";
import { Segmented } from "../ui/Segmented";
import { SelectField } from "./SelectField";

const FREQUENCIES: { id: Frequency; label: string }[] = [
  { id: "hourly", label: "Hourly" },
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "custom", label: "Custom" },
];
/** Typing waits this long before the next runs are asked for. */
const PREVIEW_MS = 300;

interface ScheduleFieldsProps {
  schedule: Schedule;
  timezone: string;
  /** Why saving refused the schedule. */
  error: string | null;
  onSchedule: (schedule: Schedule) => void;
  onTimezone: (timezone: string) => void;
}

/** When it runs: how often, the zone it is read in and the next times that gives. */
export function ScheduleFields({ schedule, timezone, error, onSchedule, onTimezone }: ScheduleFieldsProps) {
  const { frequency, minute, hour, days, cron } = schedule;
  const patch = (change: Partial<Schedule>) => onSchedule({ ...schedule, ...change });

  const pickFrequency = (next: Frequency) => {
    // A custom one starts from what was chosen until then.
    patch(next === "custom" && frequency !== "custom" ? { frequency: next, cron: toCron(schedule) } : { frequency: next });
  };

  const toggleDay = (day: number) => {
    const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day];
    // A week with no day never comes.
    if (next.length > 0) patch({ days: next });
  };

  return (
    <fieldset className="form-group" data-field="schedule">
      <legend>Schedule</legend>
      <Segmented label="How often" options={FREQUENCIES} value={frequency} onChange={pickFrequency} />

      {frequency === "weekly" && (
        <div className="day-toggles" role="group" aria-label="Days">
          {WEEK.map((day) => (
            <button key={day} type="button" className="day-btn" aria-pressed={days.includes(day)} onClick={() => toggleDay(day)}>
              {DAY_NAMES[day]}
            </button>
          ))}
        </div>
      )}

      {frequency === "hourly" && (
        <label className="field">
          Minute
          <input
            type="number"
            min={0}
            max={59}
            value={minute}
            onChange={(e) => patch({ minute: Math.min(59, Math.max(0, Math.floor(Number(e.target.value)) || 0)) })}
          />
        </label>
      )}
      {(frequency === "daily" || frequency === "weekly") && (
        <label className="field">
          Time
          <input
            type="time"
            value={clockOf(hour, minute)}
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (h !== undefined && m !== undefined && e.target.value) patch({ hour: h, minute: m });
            }}
          />
        </label>
      )}
      {frequency === "custom" && (
        <label className="field">
          Cron expression
          <input
            className="mono"
            value={cron}
            placeholder="0 9 * * 1-5"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={error !== null || undefined}
            onChange={(e) => patch({ cron: e.target.value })}
          />
        </label>
      )}

      <ZoneField timezone={timezone} onPick={onTimezone} />
      <NextRuns cron={toCron(schedule)} timezone={timezone} />
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
      <p className="form-hint">Runs while Tiny Coder is open.</p>
    </fieldset>
  );
}

function ZoneField({ timezone, onPick }: { timezone: string; onPick: (timezone: string) => void }) {
  return (
    <SelectField label="Time zone" value={timezone}>
      {(close) => (
        <ZoneList
          current={timezone}
          onPick={(zone) => {
            onPick(zone);
            close();
          }}
        />
      )}
    </SelectField>
  );
}

/** The zones this system knows, searched by name. */
function ZoneList({ current, onPick }: { current: string; onPick: (zone: string) => void }) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  // The Mac's and the chosen one first, which the system's list may not even name.
  const zones = useMemo(() => [...new Set([current, localZone(), ...Intl.supportedValuesOf("timeZone")])], [current]);
  const words = query.toLowerCase().replaceAll(" ", "_");
  const shown = zones.filter((z) => z.toLowerCase().includes(words));

  return (
    <>
      <div className="menu-input">
        <Search size={13} className="text-3" />
        <input
          autoFocus
          value={query}
          aria-label="Search time zones"
          placeholder="Search time zones…"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setCursor((c) => Math.max(0, Math.min(shown.length - 1, c + step)));
            } else if (e.key === "Enter") {
              e.preventDefault();
              const zone = shown[cursor];
              if (zone) onPick(zone);
            }
          }}
        />
      </div>
      <div className="menu-scroll">
        {shown.map((zone, i) => (
          <button
            key={zone}
            type="button"
            role="menuitem"
            ref={i === cursor ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
            className={`menu-item hover-item${zone === current ? " is-checked" : ""}${i === cursor && query ? " is-cursor" : ""}`}
            onClick={() => onPick(zone)}
          >
            <span className="menu-item-label">{zone}</span>
          </button>
        ))}
        {shown.length === 0 && <MenuItem label="No time zones" disabled onSelect={() => {}} />}
      </div>
    </>
  );
}

/** The next three times the schedule comes round, as Rust reads it, or why it can't. */
function NextRuns({ cron, timezone }: { cron: string; timezone: string }) {
  const [result, setResult] = useState<{ times: number[] } | { error: string } | null>(null);

  useEffect(() => {
    // The latest answer wins.
    let current = true;
    const timer = window.setTimeout(() => {
      previewSchedule(cron, timezone).then(
        (times) => current && setResult({ times }),
        (e) => current && setResult({ error: toAppError(e).message }),
      );
    }, PREVIEW_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [cron, timezone]);

  return (
    // Always as tall as three times, so nothing below moves.
    <div className="next-runs" aria-live="polite">
      <span>Next runs</span>
      {result &&
        ("error" in result ? (
          <span>{result.error}</span>
        ) : (
          result.times.map((time) => <span key={time}>{formatWhen(time, timezone)}</span>)
        ))}
    </div>
  );
}
