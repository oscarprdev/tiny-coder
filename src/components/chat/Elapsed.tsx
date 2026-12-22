import { useEffect, useState } from "react";
import { formatDuration } from "../../lib/turns";

/** Time running since `since`, counting up. Nothing shows for the first `after` milliseconds. */
export function Elapsed({ since, after = 0 }: { since: number; after?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const ms = now - since;
  // Hidden from screen readers, which would read out every second.
  return ms < after ? null : (
    <span className="elapsed" aria-hidden>
      {formatDuration(ms)}
    </span>
  );
}
