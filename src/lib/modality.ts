/** Whether the keyboard or the pointer was used last. */
let keyboard = false;

window.addEventListener("keydown", () => (keyboard = true), true);
window.addEventListener("pointerdown", () => (keyboard = false), true);

export const byKeyboard = () => keyboard;
