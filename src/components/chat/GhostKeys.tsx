import { type CSSProperties, memo } from "react";

/** A key: its label, and its width when it is not a letter's. */
type Key = string | [label: string, width: number];

const SPACE = "";
const ROWS: Key[][] = [
  [["tab", 1.5], ..."QWERTYUIOP[]", "\\"],
  [["caps", 1.75], ..."ASDFGHJKL;'", ["return", 1.75]],
  [["shift", 2.25], ..."ZXCVBNM,./", ["shift", 2.25]],
  ["fn", "⌃", "⌥", ["⌘", 1.25], [SPACE, 7], ["⌘", 1.25], "⌥", "⌃"],
];

/**
 * When each key goes down, in seconds: "think code play", then Return. The second space is only a
 * pause, so no key comes twice and one animation each is enough; the loop is as long as
 * `.ghost-key`'s animation.
 */
const TYPED: Record<string, number> = {
  T: 0.6,
  H: 0.96,
  I: 1.38,
  N: 1.72,
  K: 2.16,
  [SPACE]: 2.58,
  C: 3.08,
  O: 3.44,
  D: 3.88,
  E: 4.24,
  P: 4.98,
  L: 5.34,
  A: 5.78,
  Y: 6.12,
  return: 6.84,
};

/** A faint keyboard that types by itself over an empty thread's question. All its motion is in CSS. */
export const GhostKeys = memo(function GhostKeys() {
  return (
    <span className="ghost-keys" aria-hidden>
      {ROWS.map((row, r) => (
        <span key={r} className="ghost-row">
          {row.map((key, k) => {
            const [label, width] = typeof key === "string" ? [key, 1] : key;
            const at = TYPED[label];
            return (
              <span
                key={k}
                className={`ghost-key${at === undefined ? "" : " is-typed"}`}
                style={{ flexGrow: width, "--at": at === undefined ? undefined : `${at}s` } as CSSProperties}
              >
                {label}
              </span>
            );
          })}
        </span>
      ))}
    </span>
  );
});
