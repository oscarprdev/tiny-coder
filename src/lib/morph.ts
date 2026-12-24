import { flushSync } from "react-dom";

/** What travels, marked `data-morph` in the markup and styled as `morph-<part>` (app.css). */
const PARTS = ["box", "icon", "title"] as const;

/** Those named for the last transition: a name used twice would skip the next one. */
let named: HTMLElement[] = [];
/** Only the last transition takes its names off once over. */
let latest = 0;

function unname() {
  for (const el of named) el.style.viewTransitionName = "";
  named = [];
}

/** The parts of `root`, itself or what is inside it. */
function name(root: HTMLElement) {
  for (const part of PARTS) {
    const selector = `[data-morph="${part}"]`;
    const el = root.matches(selector) ? root : root.querySelector<HTMLElement>(selector);
    if (!el) continue;
    el.style.viewTransitionName = `morph-${part}`;
    named.push(el);
  }
}

/**
 * Runs `update` with a view transition that grows `from` into what `to` finds afterwards. That
 * element is marked `data-morphed`, so that it does not play its own entrance too. Without view
 * transitions, or with reduced motion, only the update runs.
 */
export function morph(from: HTMLElement | null, to: () => HTMLElement | null, update: () => void) {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!from || still || typeof document.startViewTransition !== "function") return update();
  unname();
  name(from);
  const run = ++latest;
  const transition = document.startViewTransition(() => {
    unname();
    flushSync(update);
    const target = to();
    if (!target) return;
    // It stays marked: unmarked, its entrance would play then.
    target.dataset.morphed = "";
    name(target);
  });
  // Rejected when another transition takes over, which still runs the update.
  transition.updateCallbackDone.catch(() => {});
  transition.ready.catch(() => {});
  const done = () => {
    if (run === latest) unname();
  };
  void transition.finished.then(done, done);
}
