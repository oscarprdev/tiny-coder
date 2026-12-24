import { useId, useRef } from "react";
import { fadeClasses } from "../../lib/scrollFade";
import { useKeepInView } from "../../lib/useKeepInView";
import { useScrollFades } from "../../lib/useScrollFade";

/** The track's own padding, and with the fade of its ends, as the CSS has them. */
const PADDING = 2;
const FADED = 24;

interface SegmentedProps<T extends string> {
  /** What is chosen, for screen readers. */
  label: string;
  options: { id: T; label: string }[];
  /** Null while none of them is in effect. */
  value: T | null;
  onChange: (id: T) => void;
  /** Where there may be no room for all of them: they scroll inside the track and fade at its ends. */
  scrolls?: boolean;
}

/** One choice out of a few, side by side. Native radios, so the arrow keys move it. */
export function Segmented<T extends string>({ label, options, value, onChange, scrolls = false }: SegmentedProps<T>) {
  const name = useId();
  const strip = useRef<HTMLDivElement>(null);
  useKeepInView(strip, ".scope-btn.is-on", value, scrolls ? FADED : PADDING);
  const fades = useScrollFades(strip, PADDING, { top: PADDING, sideways: true });
  const choices = (
    <div ref={strip} className={`scope-toggle${scrolls ? ` ${fadeClasses(fades)} fade-x` : ""}`} role="radiogroup" aria-label={label}>
      <span className="scope-indicator" aria-hidden />
      {options.map((option) => (
        <label key={option.id} className={`scope-btn${value === option.id ? " is-on" : ""}`}>
          <input
            type="radio"
            className="unseen-radio"
            name={name}
            checked={value === option.id}
            onChange={() => onChange(option.id)}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
  // The track is outside, as the fade would take its background along.
  return scrolls ? <div className="scope-track">{choices}</div> : choices;
}
