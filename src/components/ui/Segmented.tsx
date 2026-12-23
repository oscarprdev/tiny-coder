import { useId } from "react";

interface SegmentedProps<T extends string> {
  /** What is chosen, for screen readers. */
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}

/** One choice out of two or three, side by side. Native radios, so the arrow keys move it. */
export function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  const name = useId();
  return (
    <div className="scope-toggle" role="radiogroup" aria-label={label}>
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
}
