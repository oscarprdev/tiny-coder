import assert from "node:assert/strict";
import { test } from "node:test";
import { offsetAt, positionAt, readField, type FieldNode } from "./fieldDom.ts";

// Just enough of a DOM node for the walkers.
const text = (value: string): FieldNode => ({ nodeType: 3, nodeName: "#text", nodeValue: value, childNodes: [] });
const element = (nodeName: string, childNodes: FieldNode[], attributes: Record<string, string> = {}): FieldNode => ({
  nodeType: 1,
  nodeName,
  nodeValue: null,
  childNodes,
  getAttribute: (name) => attributes[name] ?? null,
});
const br = () => element("BR", []);
/** A chip's host: what is drawn inside must not count. */
const chip = (name: string, content = text(`/${name}`)) => element("SPAN", [content], { "data-token": `/${name}` });
const field = (...childNodes: FieldNode[]) => element("DIV", childNodes);

test("reads text and chips, with their offsets", () => {
  assert.deepEqual(readField(field(text("use "), chip("tauri"), text(" now"))), [
    { kind: "text", text: "use " },
    { kind: "chip", mark: "/", name: "tauri", start: 4, end: 10 },
    { kind: "text", text: " now" },
  ]);
});

test("joins the text nodes the browser splits", () => {
  assert.deepEqual(readField(field(text("ab"), text(""), text("c"))), [{ kind: "text", text: "abc" }]);
});

test("the last line break only holds the caret", () => {
  assert.deepEqual(readField(field(br())), []);
  assert.deepEqual(readField(field(text("a"), br())), [{ kind: "text", text: "a" }]);
  assert.deepEqual(readField(field(text("a\n"), br())), [{ kind: "text", text: "a\n" }]);
  assert.deepEqual(readField(field(text("a\n\n"))), [{ kind: "text", text: "a\n" }]);
  assert.deepEqual(readField(field(chip("tauri"), br())), [{ kind: "chip", mark: "/", name: "tauri", start: 0, end: 6 }]);
});

test("a boundary in a text node is its offset in the string", () => {
  const after = text(" now");
  const root = field(text("use "), chip("tauri"), after);
  assert.equal(offsetAt(root, after, 2), 12);
});

test("a boundary between the field's children counts what is before it", () => {
  const root = field(text("use "), chip("tauri"), br());
  assert.equal(offsetAt(root, root, 1), 4);
  assert.equal(offsetAt(root, root, 2), 10);
  // Past the placeholder is still the end of the string.
  assert.equal(offsetAt(root, root, 3), 10);
});

test("a boundary inside a chip snaps to one of its sides", () => {
  const label = text("/tauri");
  const host = chip("tauri", label);
  const root = field(text("a "), host);
  assert.equal(offsetAt(root, label, 0), 2);
  assert.equal(offsetAt(root, label, 3), 8);
  assert.equal(offsetAt(root, host, 0), 2);
  assert.equal(offsetAt(root, host, 1), 8);
});

test("a node outside the field has no offset", () => {
  assert.equal(offsetAt(field(text("a")), text("a"), 0), null);
});

test("an offset becomes a boundary in text", () => {
  const first = text("use ");
  const after = text(" now");
  const root = field(first, chip("tauri"), after);
  assert.deepEqual(positionAt(root, 2), { node: first, offset: 2 });
  assert.deepEqual(positionAt(root, 4), { node: first, offset: 4 });
  assert.deepEqual(positionAt(root, 10), { node: after, offset: 0 });
  assert.deepEqual(positionAt(root, 14), { node: after, offset: 4 });
});

test("an offset next to a chip with no text there is between the children", () => {
  const root = field(chip("tauri"), br());
  assert.deepEqual(positionAt(root, 0), { node: root, offset: 0 });
  assert.deepEqual(positionAt(root, 6), { node: root, offset: 1 });
  // Inside the chip there is no caret.
  assert.deepEqual(positionAt(root, 3), { node: root, offset: 1 });
});

test("an offset past the end stops at the end", () => {
  const root = field(chip("tauri"));
  assert.deepEqual(positionAt(root, 99), { node: root, offset: 1 });
  assert.deepEqual(positionAt(field(), 0).offset, 0);
});
