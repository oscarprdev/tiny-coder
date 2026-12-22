import { useCallback, useEffect, useRef, useState } from "react";
import { toAppError, type AppError } from "./ipc";

/** Coming back to the window reads again, unless it was read this recently. */
const FOCUS_FRESH_MS = 10_000;

export interface Remote<T> {
  /** The last answer. It stays while a newer one is read, and when that fails. */
  data: T | null;
  /** Why the last read failed. */
  error: AppError | null;
  loading: boolean;
  /** Reads again; resolves once the newest answer is in, also when a later read took over. */
  reload: () => Promise<void>;
}

/** Reads something from GitHub on mount and when the window regains focus. `read` must be stable. */
export function useRemote<T>(read: () => Promise<T>): Remote<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [loading, setLoading] = useState(true);
  /** The latest read; older answers are ignored. */
  const latest = useRef(0);
  /** The latest read's end, which the ones it replaced wait for. */
  const settled = useRef<Promise<void>>(Promise.resolve());
  const readAt = useRef(0);

  const reload = useCallback(() => {
    const mine = ++latest.current;
    readAt.current = Date.now();
    setLoading(true);
    const run = async (): Promise<void> => {
      try {
        const next = await read();
        if (latest.current !== mine) return settled.current;
        setData(next);
        setError(null);
      } catch (e) {
        if (latest.current !== mine) return settled.current;
        setError(toAppError(e));
      }
      setLoading(false);
    };
    settled.current = run();
    return settled.current;
  }, [read]);

  useEffect(() => {
    void reload();
    const onFocus = () => {
      if (Date.now() - readAt.current > FOCUS_FRESH_MS) void reload();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      latest.current++;
      // The read left behind would otherwise wait for itself.
      settled.current = Promise.resolve();
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  return { data, error, loading, reload };
}
