/** One place of a number going from one value to another, as a reel of digits. */
export interface DigitRoll {
  /** 0 for the units, 1 for the tens. */
  place: number;
  /** The digits from top to bottom; "" is the blank of a place the number doesn't reach. */
  strip: string[];
  /** The rows of `strip` that show first and last. */
  start: number;
  end: number;
  width: "same" | "grows" | "shrinks";
}

/**
 * The reels that take `from` to `to`, two whole numbers from 0 up, most significant first. A
 * growing number's digits move up and a shrinking one's down, both wrapping around like an odometer.
 */
export function rollDigits(from: number, to: number): DigitRoll[] {
  const before = String(from);
  const after = String(to);
  const rising = to > from;
  const places = Math.max(before.length, after.length);
  return Array.from({ length: places }, (_, i) => {
    const place = places - 1 - i;
    const first = before[before.length - 1 - place] ?? "";
    const last = after[after.length - 1 - place] ?? "";
    const travel = rising ? between(first, last) : between(last, first);
    const end = travel.length - 1;
    return {
      place,
      strip: travel,
      start: rising ? 0 : end,
      end: rising ? end : 0,
      width: first === "" ? "grows" : last === "" ? "shrinks" : "same",
    };
  });
}

/** `low` up to `high`, past nine when needed. A blank is one step from any digit. */
function between(low: string, high: string): string[] {
  if (low === high) return [low];
  if (low === "" || high === "") return [low, high];
  const steps = (Number(high) - Number(low) + 10) % 10;
  return Array.from({ length: steps + 1 }, (_, i) => String((Number(low) + i) % 10));
}
