import { type RefObject, useEffect } from "react";
import { codeOf } from "./ghostKeys";

/** The least a key stays down: a tap on the trackpad is over before it could be seen. */
const TAP_MS = 90;
/** After the last press, how long until the keyboard types by itself again. */
const REST_MS = 3000;
/** What holds a key pressed with the mouse; those of the user's keyboard are held by their code. */
const MOUSE = "mouse";

interface Hold {
  code: string;
  since: number;
  timer?: number;
}

/**
 * Has the keyboard of `GhostKeys` answer the user: a click presses the key under the pointer, and so
 * does typing in the composer below. All by hand on the elements, with no React render: `data-down`
 * on a key and `data-live` on the board while it is the user's. The rest, hover included, is CSS.
 */
export function useGhostKeys(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const board = ref.current;
    const greeting = board?.closest(".composer-greeting");
    const slot = board?.closest(".composer-slot");
    if (!board || !greeting || !slot) return;

    const keys = new Map<string, HTMLElement>();
    for (const el of board.querySelectorAll<HTMLElement>("[data-code]")) keys.set(el.dataset.code ?? "", el);
    const held = new Map<string, Hold>();
    let rest = 0;

    // The class first: it is all a thread with messages has to ask on every key.
    const showing = () => !greeting.classList.contains("is-gone") && getComputedStyle(board).visibility === "visible";

    const lift = (by: string) => {
      const hold = held.get(by);
      if (!hold) return;
      window.clearTimeout(hold.timer);
      held.delete(by);
      // It may be down twice: with the mouse and from the keyboard.
      if (![...held.values()].some(({ code }) => code === hold.code)) delete keys.get(hold.code)?.dataset.down;
      window.clearTimeout(rest);
      if (held.size === 0) rest = window.setTimeout(() => delete board.dataset.live, REST_MS);
    };
    const press = (by: string, code: string) => {
      const el = keys.get(code);
      if (!el) return;
      lift(by);
      window.clearTimeout(rest);
      held.set(by, { code, since: performance.now() });
      board.dataset.live = "";
      el.dataset.down = "";
    };
    const release = (by: string) => {
      const hold = held.get(by);
      if (!hold) return;
      window.clearTimeout(hold.timer);
      hold.timer = window.setTimeout(() => lift(by), Math.max(0, hold.since + TAP_MS - performance.now()));
    };
    const releaseAll = () => [...held.keys()].forEach(release);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !(e.target instanceof Node) || !slot.contains(e.target) || !showing()) return;
      const code = codeOf(e);
      if (!code) return;
      press(e.code, code);
      // No `keyup` comes for these: Caps Lock's is for switching it off, and macOS says nothing of
      // the keys let go while ⌘ is down.
      if (e.code === "CapsLock" || (e.metaKey && e.key !== "Meta")) release(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Switched off: a press like the one that switched it on.
      if (e.code === "CapsLock") onKeyDown(e);
      // Those already down when ⌘ was pressed.
      else if (e.key === "Meta") releaseAll();
      else release(e.code);
    };

    const onPointerDown = (e: PointerEvent) => {
      // Ctrl+click is a right click.
      if (e.button !== 0 || e.ctrlKey || !(e.target instanceof Element)) return;
      const code = e.target.closest<HTMLElement>("[data-code]")?.dataset.code;
      if (code) press(MOUSE, code);
    };
    const onPointerUp = () => release(MOUSE);
    // The composer keeps its focus and caret.
    const onMouseDown = (e: MouseEvent) => e.preventDefault();

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", releaseAll);
    board.addEventListener("pointerdown", onPointerDown);
    board.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", releaseAll);
      board.removeEventListener("pointerdown", onPointerDown);
      board.removeEventListener("mousedown", onMouseDown);
      [...held.keys()].forEach(lift);
      window.clearTimeout(rest);
      delete board.dataset.live;
    };
  }, [ref]);
}
