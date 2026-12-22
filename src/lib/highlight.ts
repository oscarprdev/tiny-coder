import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const LANGUAGES = {
  bash,
  c,
  cpp,
  css,
  diff,
  go,
  ini,
  java,
  javascript,
  json,
  markdown,
  python,
  ruby,
  rust,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};

for (const [name, definition] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, definition);

const BY_EXTENSION: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  json: "json",
  jsonc: "json",
  css: "css",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  mdx: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  env: "ini",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  rs: "rust",
  go: "go",
  rb: "ruby",
  java: "java",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  sql: "sql",
  diff: "diff",
  patch: "diff",
};

/** Above this size, highlighting is skipped: it would stall typing. */
export const MAX_HIGHLIGHT_CHARS = 200_000;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function languageFor(path: string): string | null {
  const name = path.split("/").pop() ?? path;
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : name.toLowerCase();
  return BY_EXTENSION[ext] ?? null;
}

/**
 * Returns safe HTML for `code`. Never throws: unknown languages, huge files and
 * highlighter errors all fall back to escaped plain text.
 */
export function highlightToHtml(code: string, path: string): string {
  return highlightLanguage(code, languageFor(path));
}

/** Same as `highlightToHtml`, for a code fence tag such as `rust`, `ts` or `bash`. */
export function highlightTagToHtml(code: string, tag: string): string {
  const name = tag.toLowerCase();
  return highlightLanguage(code, BY_EXTENSION[name] ?? name);
}

function highlightLanguage(code: string, language: string | null): string {
  if (!language || code.length > MAX_HIGHLIGHT_CHARS || !hljs.getLanguage(language)) {
    return escapeHtml(code);
  }
  try {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}

/** A piece of a line and the class that colours it, empty for plain text. */
export interface CodeSpan {
  text: string;
  className: string;
}

const HTML_PARTS = /<span class="([^"]*)">|<\/span>|&(amp|lt|gt|quot|#x27);|[^<&]+/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'" };

/**
 * Colours lines that follow each other, so a comment or a string over several of them is
 * known as one. Each line comes as spans, not HTML, so parts of it can also be marked.
 */
export function highlightLines(lines: string[], path: string): CodeSpan[][] {
  const result: CodeSpan[][] = [[]];
  /** The classes of the open tags; the innermost one colours. */
  const open: string[] = [];
  const add = (text: string) => {
    const className = open[open.length - 1] ?? "";
    text.split("\n").forEach((part, i) => {
      if (i > 0) result.push([]);
      if (!part) return;
      const line = result[result.length - 1]!;
      const last = line[line.length - 1];
      if (last?.className === className) last.text += part;
      else line.push({ text: part, className });
    });
  };
  for (const [whole, className, entity] of highlightToHtml(lines.join("\n"), path).matchAll(HTML_PARTS)) {
    if (className !== undefined) open.push(className);
    else if (whole === "</span>") open.pop();
    else add(entity ? ENTITIES[entity]! : whole);
  }
  return result;
}
