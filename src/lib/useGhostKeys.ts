import { type RefObject, useEffect } from "react";
import { codeOf } from "./ghostKeys";

/** How far the board leans towards the pointer at the edges of the chat, in degrees. */
const LEAN_X = 4;
const LEAN_Y = 5;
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

const clamp = (value: number) => Math.min(Math.max(value, -1), 1);

/**
 * Has the keyboard of `GhostKeys` answer the user: it leans towards the pointer, a click presses
 * the key under it, and so does typing in the composer below. All by hand on the elements, with no
 * React render: `data-down` on a key, `data-live` on the board while it is the user's, and the two
 * angles of the lean. The rest is CSS.
 */
export function useGhostKeys(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const board = ref.current;
    const greeting = board?.closest(".composer-greeting");
    const slot = board?.closest(".composer-slot");
    const chat = board?.closest<HTMLElement>(".chat");
    if (!board || !greeting || !slot || !chat) return;

    const keys = new Map<string, HTMLElement>();
    for (const el of board.querySelectorAll<HTMLElement>("[data-code]")) keys.set(el.dataset.code ?? "", el);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const held = new Map<string, Hold>();
    let rest = 0;

    // The class first: it is all a thread with messages has to ask while the pointer moves.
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

    const onMove = (e: PointerEvent) => {
      if (still.matches || !showing()) return;
      const { left, top, width, height } = chat.getBoundingClientRect();
      if (!width || !height) return;
      const x = clamp(((e.clientX - left) / width) * 2 - 1);
      const y = clamp(((e.clientY - top) / height) * 2 - 1);
      board.style.setProperty("--lean-x", `${(-y * LEAN_X).toFixed(2)}deg`);
      board.style.setProperty("--lean-y", `${(x * LEAN_Y).toFixed(2)}deg`);
    };
    const onLeave = () => {
      board.style.removeProperty("--lean-x");
      board.style.removeProperty("--lean-y");
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", releaseAll);
    board.addEventListener("pointerdown", onPointerDown);
    board.addEventListener("mousedown", onMouseDown);
    chat.addEventListener("pointermove", onMove, { passive: true });
    chat.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", releaseAll);
      board.removeEventListener("pointerdown", onPointerDown);
      board.removeEventListener("mousedown", onMouseDown);
      chat.removeEventListener("pointermove", onMove);
      chat.removeEventListener("pointerleave", onLeave);
      [...held.keys()].forEach(lift);
      window.clearTimeout(rest);
      delete board.dataset.live;
    };
  }, [ref]);
}
