const SQUARES = 5;

/** How many of the five squares each side takes. A side with any line has at least one. */
function squares(additions: number, deletions: number): ("add" | "del" | "none")[] {
  const total = additions + deletions;
  const share = (lines: number) => {
    if (lines === 0) return 0;
    return total <= SQUARES ? lines : Math.max(1, Math.floor((lines / total) * SQUARES));
  };
  const added = share(additions);
  const removed = share(deletions);
  return Array.from({ length: SQUARES }, (_, i) => (i < added ? "add" : i < added + removed ? "del" : "none"));
}

/** Lines added and removed, and their share as five squares. */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="diff-stat">
      {(additions > 0 || deletions === 0) && <span className="add">+{additions}</span>}
      {deletions > 0 && <span className="del">−{deletions}</span>}
      <span className="diff-squares" aria-hidden>
        {squares(additions, deletions).map((kind, i) => (
          <i key={i} className={`is-${kind}`} />
        ))}
      </span>
    </span>
  );
}
