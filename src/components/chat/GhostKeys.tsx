import { type CSSProperties, memo, useRef } from "react";
import { DEMO, ROWS } from "../../lib/ghostKeys";
import { useGhostKeys } from "../../lib/useGhostKeys";
import { useComposerDrafts } from "../../store/composerDrafts";

/**
 * A faint keyboard over an empty thread's question. It types by itself until the user does: while
 * the draft has text, or a key was just pressed, it only follows the user (`useGhostKeys`).
 */
export const GhostKeys = memo(function GhostKeys({ draftKey }: { draftKey: string }) {
  const board = useRef<HTMLSpanElement>(null);
  const drafting = useComposerDrafts((s) => Boolean(s.text[draftKey]));
  useGhostKeys(board);

  return (
    <span className="ghost-keys" data-drafting={drafting ? "" : undefined} aria-hidden>
      <span className="ghost-board" ref={board}>
        {ROWS.map((row, r) => (
          <span key={r} className="ghost-row">
            {row.map(({ code, label, width }) => {
              const at = DEMO[code];
              return (
                <span
                  key={code}
                  className={`ghost-key${at === undefined ? "" : " is-typed"}`}
                  data-code={code}
                  style={{ flexGrow: width, "--at": at === undefined ? undefined : `${at}s` } as CSSProperties}
                >
                  <span className="ghost-cap">{label}</span>
                </span>
              );
            })}
          </span>
        ))}
      </span>
    </span>
  );
});
