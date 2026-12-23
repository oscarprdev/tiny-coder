/**
 * The composer's editable DOM read as the draft string. A chip's host (`data-token`) counts as
 * its token, `/name` or `@name`, whatever is drawn inside, and a line break at the very end only holds the caret
 * (the browser adds one there, and it draws no line).
 */
import type { Segment } from "./composerText.ts";
import type { Mark } from "./skillTokens.ts";

/** The part of a DOM `Node` read here. */
export interface FieldNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<FieldNode>;
  getAttribute?(name: string): string | null;
}

/** The attribute that marks a chip's host, with its token as written. */
export const CHIP_ATTRIBUTE = "data-token";

const ELEMENT = 1;
const TEXT = 3;

const chipToken = (node: FieldNode) =>
  node.nodeType === ELEMENT ? (node.getAttribute?.(CHIP_ATTRIBUTE) ?? null) : null;

const children = (node: FieldNode) => Array.from(node.childNodes);

/** A chip or a line break: the caret goes before or after it, never inside. */
const isAtom = (node: FieldNode) => chipToken(node) !== null || node.nodeName === "BR";

function textOf(node: FieldNode): string {
  if (node.nodeType === TEXT) return node.nodeValue ?? "";
  if (node.nodeType !== ELEMENT) return "";
  const token = chipToken(node);
  if (token !== null) return token;
  if (node.nodeName === "BR") return "\n";
  return children(node).map(textOf).join("");
}

const fieldText = (root: FieldNode) => textOf(root).replace(/\n$/, "");

export function readField(root: FieldNode): Segment[] {
  const text = fieldText(root);
  const segments: Segment[] = [];
  let from = 0;
  let at = 0;
  const textUpTo = (end: number) => {
    if (end > from) segments.push({ kind: "text", text: text.slice(from, end) });
  };
  const visit = (node: FieldNode) => {
    const token = chipToken(node);
    if (token !== null) {
      const end = at + token.length;
      textUpTo(at);
      segments.push({ kind: "chip", mark: token[0] as Mark, name: token.slice(1), start: at, end });
      from = at = end;
    } else if (node.nodeType === TEXT || node.nodeName === "BR") {
      at += textOf(node).length;
    } else {
      children(node).forEach(visit);
    }
  };
  children(root).forEach(visit);
  textUpTo(text.length);
  return segments;
}

const contains = (node: FieldNode, other: FieldNode): boolean =>
  node === other || children(node).some((child) => contains(child, other));

/** The offset in the string of a DOM boundary (as a selection gives it); null outside the field. */
export function offsetAt(root: FieldNode, container: FieldNode, offset: number): number | null {
  let count = 0;
  const visit = (node: FieldNode): boolean => {
    const token = chipToken(node);
    if (token !== null) {
      const length = token.length;
      if (!contains(node, container)) {
        count += length;
        return false;
      }
      if (offset > 0) count += length;
      return true;
    }
    if (node === container) {
      if (node.nodeType === TEXT) count += Math.min(offset, textOf(node).length);
      else for (const child of children(node).slice(0, offset)) count += textOf(child).length;
      return true;
    }
    if (node.nodeType === TEXT || node.nodeName === "BR") {
      count += textOf(node).length;
      return false;
    }
    return children(node).some(visit);
  };
  return visit(root) ? Math.min(count, fieldText(root).length) : null;
}

/** The DOM boundary at an offset in the string. */
export function positionAt(root: FieldNode, at: number): { node: FieldNode; offset: number } {
  let left = Math.max(at, 0);
  const find = (parent: FieldNode): { node: FieldNode; offset: number } | null => {
    for (const [index, child] of children(parent).entries()) {
      const length = textOf(child).length;
      if (child.nodeType === TEXT) {
        if (left <= length) return { node: child, offset: left };
        left -= length;
      } else if (isAtom(child)) {
        if (left === 0) return { node: parent, offset: index };
        // An offset inside a chip lands after it.
        left = Math.max(left - length, 0);
      } else {
        const found = find(child);
        if (found) return found;
      }
    }
    return null;
  };
  return find(root) ?? { node: root, offset: root.childNodes.length };
}
