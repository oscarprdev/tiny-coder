/**
 * Where an element React removed goes back to while it leaves (see `useLeave`). Its own parent,
 * when that is still on the page: what is placed against it keeps its place. Without it only a
 * `fixed` element can still show where it was, on the body; anything else is not put back.
 */
export function leaveHost<T extends { isConnected: boolean }>(parent: T | null, fixed: boolean, body: T): T | null {
  if (parent?.isConnected) return parent;
  return fixed ? body : null;
}
