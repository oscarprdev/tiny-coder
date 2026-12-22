import { Elapsed } from "./Elapsed";

/** The line under a running turn: what it is doing and for how long. */
export function Thinking({ text, since }: { text: string; since: number }) {
  return (
    <span className="thinking">
      <span className="shimmer">{text}…</span>
      <Elapsed since={since} after={2000} />
    </span>
  );
}
