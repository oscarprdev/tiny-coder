import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { previewSchedule } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { clockOf, DAY_NAMES, formatWhen, localZone, toCron, WEEK, type Frequency, type Schedule } from "../../lib/schedule";
import { useDialogFocus } from "../../lib/useDialogFocus";
import { useEscape } from "../../lib/useEscape";
import { IconButton } from "../ui/IconButton";
import { Segmented } from "../ui/Segmented";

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
  onSchedule: (schedule: Schedule) => void;
  onTimezone: (timezone: string) => void;
}

/**
 * When it runs: how often, the zone it is read in and the next times that gives. It fills a popover
 * of a fixed height, as that is placed once, and the zones take its place rather than open over it.
 */
export function ScheduleFields({ schedule, timezone, onSchedule, onTimezone }: ScheduleFieldsProps) {
  const box = useRef<HTMLDivElement>(null);
  /** Null until the zones have been open, then whether they are. */
  const [zones, setZones] = useState<boolean | null>(null);
  useDialogFocus(box, '[type="radio"]:checked');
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

  if (zones) {
    return (
      <div ref={box} className="schedule-form" tabIndex={-1}>
        <ZoneList
          current={timezone}
          onBack={() => setZones(false)}
          onPick={(zone) => {
            onTimezone(zone);
            setZones(false);
          }}
        />
      </div>
    );
  }

  return (
    <div ref={box} className="schedule-form" tabIndex={-1}>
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
          Cron
          <input
            className="mono"
            value={cron}
            placeholder="0 9 * * 1-5"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => patch({ cron: e.target.value })}
          />
        </label>
      )}

      {/* Coming back from the zones, the focus is on it again. */}
      <button type="button" className="schedule-zone" autoFocus={zones === false} onClick={() => setZones(true)}>
        Time zone
        <span className="truncate">{timezone}</span>
        <ChevronRight size={13} />
      </button>
      <NextRuns cron={toCron(schedule)} timezone={timezone} />
      <p className="schedule-note">Runs while Tiny Coder is open.</p>
    </div>
  );
}

/** The zones this system knows, searched by name. */
function ZoneList({ current, onPick, onBack }: { current: string; onPick: (zone: string) => void; onBack: () => void }) {
  // Back to the schedule first, then the popover closes.
  useEscape(onBack);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  // The Mac's and the chosen one first, which the system's list may not even name.
  const zones = useMemo(() => [...new Set([current, localZone(), ...Intl.supportedValuesOf("timeZone")])], [current]);
  const words = query.toLowerCase().replaceAll(" ", "_");
  const shown = zones.filter((z) => z.toLowerCase().includes(words));

  return (
    <>
      <div className="menu-input zone-search">
        <IconButton label="Back" size="sm" onClick={onBack}>
          <ArrowLeft size={14} />
        </IconButton>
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
      <div className="menu-scroll zone-list">
        {shown.map((zone, i) => (
          <button
            key={zone}
            type="button"
            aria-pressed={zone === current}
            ref={i === cursor ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
            className={`menu-item hover-item${zone === current ? " is-checked" : ""}${i === cursor && query ? " is-cursor" : ""}`}
            onClick={() => onPick(zone)}
          >
            <span className="menu-item-label">{zone}</span>
          </button>
        ))}
        {shown.length === 0 && <div className="menu-empty">No time zones</div>}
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
