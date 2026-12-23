/**
 * Runs one read of each key at a time. `request` is someone asking: it joins a running read.
 * `changed` says what was read may be old: during a read it asks for one more afterwards.
 * `isLoud` tells the read whether someone asked for it, so it can show progress and failures.
 */
export function readQueue(
  read: (key: string, isLoud: () => boolean) => Promise<void>,
  wanted: (key: string) => boolean,
) {
  const running = new Map<string, Promise<void>>();
  const stale = new Set<string>();
  const loud = new Set<string>();

  const start = (key: string): Promise<void> => {
    const work = read(key, () => loud.has(key)).finally(() => {
      running.delete(key);
      loud.delete(key);
      if (stale.delete(key) && wanted(key)) void start(key);
    });
    running.set(key, work);
    return work;
  };

  return {
    running: (key: string) => running.get(key),
    request(key: string): Promise<void> {
      loud.add(key);
      return running.get(key) ?? start(key);
    },
    changed(key: string): void {
      if (running.has(key)) stale.add(key);
      else void start(key);
    },
    /** Forgets the read a key had pending. */
    drop(key: string): void {
      stale.delete(key);
    },
  };
}
