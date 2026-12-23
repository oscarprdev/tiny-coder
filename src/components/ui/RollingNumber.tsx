import { useState, type CSSProperties } from "react";
import { rollDigits } from "../../lib/rollingDigits";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A whole number whose digits roll to each new value, like an odometer. At rest it is plain text.
 * Give it a `key` naming what it counts, so another folder's number just shows.
 */
export function RollingNumber({ value }: { value: number }) {
  const [roll, setRoll] = useState({ from: value, to: value });
  // Adjusted while rendering, so the new number never shows before it rolls to it.
  if (roll.to !== value) setRoll({ from: reducedMotion() ? value : roll.to, to: value });
  if (roll.from === roll.to) return <span className="rolling">{value}</span>;

  return (
    <span className="rolling" onAnimationEnd={() => setRoll({ from: value, to: value })}>
      <span className="sr-only">{value}</span>
      <span key={`${roll.from}:${roll.to}`} aria-hidden="true">
        {rollDigits(roll.from, roll.to).map(({ place, strip, start, end, width }) => (
          <span key={place} className={`rolling-digit is-${width}`}>
            {/* Gives the digit its width, height and baseline. */}
            <span className="rolling-space">0</span>
            <span className="rolling-reel" style={{ "--from": start, "--to": end } as CSSProperties}>
              {strip.map((digit, i) => (
                <span key={i}>{digit}</span>
              ))}
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}
