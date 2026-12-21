import { Orb } from "@yogesharc/thinking-orbs";

/** The "Thinking…" line while a turn has not written anything yet. */
export function Thinking() {
  return (
    <span className="thinking">
      <Orb state="idle" label="Thinking" />
      <span className="shimmer">Thinking…</span>
    </span>
  );
}
