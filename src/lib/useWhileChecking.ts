import { useEffect, useRef } from "react";

/** GitHub works out whether a pull request can be merged after it is asked: ask again this soon, this often. */
const DELAY = 3000;
const TRIES = 3;

/** Reads again while GitHub is still checking. `answer` is what the last read gave: a new one counts as a try. */
export function useWhileChecking(checking: boolean, answer: unknown, reload: () => Promise<void>) {
  const tries = useRef(0);
  useEffect(() => {
    if (!checking) tries.current = 0;
    if (!checking || tries.current >= TRIES) return;
    const timer = window.setTimeout(() => {
      tries.current += 1;
      void reload();
    }, DELAY);
    return () => window.clearTimeout(timer);
  }, [checking, answer, reload]);
}
