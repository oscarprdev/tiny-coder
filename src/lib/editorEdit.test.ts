import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backspacePair,
  caretStatus,
  detectIndent,
  duplicateLines,
  indent,
  linesRange,
  matchBracket,
  moveLines,
  newLine,
  outdent,
  toggleComment,
  typeChar,
  type Edit,
  type TextRange,
} from "./editorEdit.ts";

// In a text, `‸` is the caret and `«…»` the selection.
function parse(marked: string) {
  const caret = marked.indexOf("‸");
  if (caret !== -1) return { value: marked.replace("‸", ""), sel: { start: caret, end: caret } };
  const sel = { start: marked.indexOf("«"), end: marked.indexOf("»") - 1 };
  return { value: marked.replace("«", "").replace("»", ""), sel };
}

function show(value: string, { start, end }: TextRange) {
  if (start === end) return `${value.slice(0, start)}‸${value.slice(start)}`;
  return `${value.slice(0, start)}«${value.slice(start, end)}»${value.slice(end)}`;
}

/** The text after a command, or null when it leaves the key to the browser. */
function run(marked: string, command: (value: string, sel: TextRange) => Edit | null) {
  const { value, sel } = parse(marked);
  const edit = command(value, sel);
  return edit && show(value.slice(0, edit.from) + edit.text + value.slice(edit.to), edit);
}

const tab = (marked: string, unit = "  ") => run(marked, (v, s) => indent(v, s, unit));
const shiftTab = (marked: string, unit = "  ") => run(marked, (v, s) => outdent(v, s, unit));
const enter = (marked: string, path = "a.ts", unit = "  ") => run(marked, (v, s) => newLine(v, s, unit, path));
const type = (marked: string, char: string, path = "a.ts") => run(marked, (v, s) => typeChar(v, s, char, path));
const comment = (marked: string, path = "a.ts") => run(marked, (v, s) => toggleComment(v, s, path));
const move = (marked: string, step: -1 | 1) => run(marked, (v, s) => moveLines(v, s, step));
const duplicate = (marked: string, step: -1 | 1) => run(marked, (v, s) => duplicateLines(v, s, step));

test("the indent unit is read from the file", () => {
  assert.equal(detectIndent("a\n\tb\n\t\tc"), "\t");
  assert.equal(detectIndent("a {\n    b\n        c\n    d\n}"), "    ");
  assert.equal(detectIndent("a:\n  b\n    c"), "  ");
  assert.equal(detectIndent(""), "  ");
  assert.equal(detectIndent("/**\n * doc\n */\nf() {\n    x\n}"), "    ");
});

test("Tab goes to the next stop at the caret", () => {
  assert.equal(tab("ab‸c"), "ab  ‸c");
  assert.equal(tab("a‸"), "a ‸");
  assert.equal(tab("a‸", "\t"), "a\t‸");
  assert.equal(tab("a«bc»d"), "a ‸d");
});

test("Tab indents every selected line", () => {
  assert.equal(tab("x\n«ab\ncd»\ny"), "x\n«  ab\n  cd»\ny");
  assert.equal(tab("f«oo\nba»r"), "  f«oo\n  ba»r");
  assert.equal(tab("«a\n\nb»"), "«  a\n\n  b»");
  assert.equal(tab("«a\n»b"), "«  a\n»b");
  assert.equal(tab("«ab»"), "«  ab»");
});

test("Shift+Tab takes one level off every selected line", () => {
  assert.equal(shiftTab("    a‸"), "  a‸");
  assert.equal(shiftTab("‸a"), null);
  assert.equal(shiftTab(" ‸  a"), "‸  a");
  assert.equal(shiftTab("«\ta\n\t\tb»", "\t"), "«a\n\tb»");
  assert.equal(shiftTab("\ta‸"), "a‸");
});

test("Enter keeps the indentation, one level more after an opening bracket", () => {
  assert.equal(enter("  ab‸cd"), "  ab\n  ‸cd");
  assert.equal(enter("f() {‸"), "f() {\n  ‸");
  assert.equal(enter("  if (x) {‸}"), "  if (x) {\n    ‸\n  }");
  assert.equal(enter("a = [‸]"), "a = [\n  ‸\n]");
  assert.equal(enter("def f():‸", "a.py", "    "), "def f():\n    ‸");
  assert.equal(enter("case a:‸"), "case a:\n‸");
  assert.equal(enter("  a«bc»d"), "  a\n  ‸d");
});

test("brackets and quotes close themselves", () => {
  assert.equal(type("‸", "("), "(‸)");
  assert.equal(type("f‸", "("), "f(‸)");
  assert.equal(type("‸foo", "("), null);
  assert.equal(type("a = ‸", '"'), 'a = "‸"');
});

test("a quote next to a word is just a quote", () => {
  assert.equal(type("don‸", "'"), null);
  assert.equal(type("‸x", '"'), null);
  assert.equal(type('""‸', '"'), null);
  assert.equal(type("fn f<‸>", "'", "a.rs"), null);
});

test("typing the closer that is there steps over it", () => {
  assert.equal(type("(‸)", ")"), "()‸");
  assert.equal(type('"a‸"', '"'), '"a"‸');
  // Another one is still owed on this line.
  assert.equal(type("((a‸)", ")"), null);
});

test("an opener or quote wraps the selection", () => {
  assert.equal(type("a «bc» d", "["), "a [«bc»] d");
  assert.equal(type("«x»", "'"), "'«x»'");
  assert.equal(type("«x»", "a"), null);
});

test("Backspace removes an empty pair", () => {
  assert.equal(run("f(‸)", backspacePair), "f‸");
  assert.equal(run('"‸"', backspacePair), "‸");
  assert.equal(run("(‸a)", backspacePair), null);
  assert.equal(run("«()»", backspacePair), null);
});

test("the bracket beside the caret finds its pair", () => {
  const value = "a(b[c]d)e";
  assert.deepEqual(matchBracket(value, 8), [1, 7]);
  assert.deepEqual(matchBracket(value, 1), [1, 7]);
  assert.deepEqual(matchBracket(value, 4), [3, 5]);
  assert.deepEqual(matchBracket(value, 3), [3, 5]);
  assert.deepEqual(matchBracket("(()", 1), [1, 2]);
  assert.equal(matchBracket("x", 1), null);
  assert.equal(matchBracket("]", 0), null);
});

test("Cmd+/ comments and uncomments lines", () => {
  assert.equal(comment("  a‸"), "  // a‸");
  assert.equal(comment("  // a‸"), "  a‸");
  assert.equal(comment("«a\n  b»"), "«// a\n//   b»");
  assert.equal(comment("«// a\nb»"), "«// // a\n// b»");
  assert.equal(comment("‸"), "// ‸");
  assert.equal(comment("x‸", "a.py"), "# x‸");
  assert.equal(comment("x‸", "Dockerfile"), "# x‸");
  assert.equal(comment("x‸", "a.zzz"), null);
});

test("where there are no line comments it uses a block", () => {
  assert.equal(comment("a { }‸", "a.css"), "/* a { }‸ */");
  assert.equal(comment("/* a */‸", "a.css"), "a‸");
  assert.equal(comment("«a»", "a.css"), "«/* a */»");
  assert.equal(comment("<p/>‸", "a.html"), "<!-- <p/>‸ -->");
  assert.equal(comment("‸", "a.css"), "/* ‸ */");
});

test("Alt+arrows move the selected lines", () => {
  assert.equal(move("a\nb‸\nc", -1), "b‸\na\nc");
  assert.equal(move("a‸\nb\nc", -1), null);
  assert.equal(move("a‸\nb\nc", 1), "b\na‸\nc");
  assert.equal(move("a\nb\nc‸", 1), null);
  assert.equal(move("«a\nb»\nc", 1), "c\n«a\nb»");
  assert.equal(move("x\n«a\n»b", -1), "«a\n»x\nb");
});

test("Shift+Alt+arrows duplicate them", () => {
  assert.equal(duplicate("a‸\nb", 1), "a\na‸\nb");
  assert.equal(duplicate("a‸\nb", -1), "a‸\na\nb");
  assert.equal(duplicate("«a\nb»", 1), "a\nb\n«a\nb»");
});

test("a range of lines takes their line breaks", () => {
  const starts = [0, 3, 6]; // "ab\ncd\nef"
  assert.deepEqual(linesRange(starts, 8, 0, 0), { start: 0, end: 3 });
  assert.deepEqual(linesRange(starts, 8, 2, 2), { start: 6, end: 8 });
  assert.deepEqual(linesRange(starts, 8, 2, 0), { start: 0, end: 8 });
  assert.deepEqual(linesRange(starts, 8, 1, 2), { start: 3, end: 8 });
});

test("the caret's place is that of the end being moved", () => {
  const starts = [0, 3]; // "ab\ncd"
  assert.equal(caretStatus(starts, 4, 4, false), "Ln 2, Col 2");
  assert.equal(caretStatus(starts, 0, 4, false), "Ln 2, Col 2 · 4 selected");
  assert.equal(caretStatus(starts, 1, 4, true), "Ln 1, Col 2 · 3 selected");
});
