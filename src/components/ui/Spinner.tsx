const BARS = 12;
/** One full turn of the fade, in seconds. */
const TURN = 1.2;

/**
 * The Geist spinner: twelve bars around a circle that fade in turn. It takes the
 * current text color and scales with `size`.
 */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <span className={`spinner${className ? ` ${className}` : ""}`} style={{ width: size, height: size }} role="status" aria-label="Loading">
      {Array.from({ length: BARS }, (_, i) => (
        <i key={i} style={{ transform: `rotate(${i * (360 / BARS)}deg)`, animationDelay: `${-TURN + (i * TURN) / BARS}s` }} />
      ))}
    </span>
  );
}
