/** Go to definition: what was clicked in a text, and the files it may come from. No DOM. */

export interface Target {
  /** What gets underlined. */
  start: number;
  end: number;
  /** The clicked thing is the quoted path of an import. */
  specifier: boolean;
  /** The name to find the declaration of; null opens a file at its start. */
  name: string | null;
  /** Relative paths the file may be, best first. */
  candidates: string[];
  /** Imported from something that is not a file of the project, so there is nothing to look for. */
  external: boolean;
}

const WORD = /[\p{L}\p{N}_$]/u;

const words = (list: string) => new Set(list.split(" "));

const SCRIPT_KEYWORDS = words(
  "if else for while do switch case break continue return function const let var class interface enum import export " +
    "new this super extends implements typeof instanceof in delete throw try catch finally await async yield static " +
    "public private protected readonly true false null undefined void with",
);
const RUST_KEYWORDS = words(
  "if else for while break continue return const let enum super in await async static true false fn struct trait impl " +
    "mod use pub crate self Self mut ref match loop move where dyn unsafe",
);
const PYTHON_KEYWORDS = words(
  "if else for while break continue return class import in try finally await async yield def lambda pass raise with " +
    "not and or is None True False elif except self",
);
const GO_KEYWORDS = words(
  "if else for switch case break continue return const var interface import true false struct func package go chan " +
    "defer select nil",
);
/** For a language without a list of its own: the words of them all, and a few more. */
const ANY_KEYWORDS = new Set([
  ...SCRIPT_KEYWORDS,
  ...RUST_KEYWORDS,
  ...PYTHON_KEYWORDS,
  ...GO_KEYWORDS,
  ...words("end then fi"),
]);

/**
 * Words that are never a name in the file's language: what is a keyword in one is a plain name in
 * another (`match`, `def`). Contextual ones (`type`, `from`) are left to the highlighter.
 */
function keywordsOf(path: string): Set<string> {
  if (/\.([cm]?[jt]s|[jt]sx|vue|svelte)$/i.test(path)) return SCRIPT_KEYWORDS;
  if (/\.rs$/i.test(path)) return RUST_KEYWORDS;
  if (/\.pyi?$/i.test(path)) return PYTHON_KEYWORDS;
  if (/\.go$/i.test(path)) return GO_KEYWORDS;
  return ANY_KEYWORDS;
}

const SCRIPT_ENDINGS = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const INDEX_ENDINGS = ["index.ts", "index.tsx", "index.js", "index.jsx"];
/** A specifier ending in one of these names that very file. */
const EXACT = /\.(css|scss|sass|less|json|svg|png|jpe?g|gif|webp|vue|svelte|md|html|txt|ya?ml|toml|tsx?|mts|cts)$/i;
/** `.js` in a specifier may stand for the TypeScript source. */
const SOURCES: Record<string, string[]> = { ".js": [".ts", ".tsx", ".d.ts"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** `parts` joined and resolved, or null when it leaves the project. */
function resolve(...parts: string[]): string | null {
  const out: string[] = [];
  for (const part of parts.join("/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/** The files a resolved path without a known ending may be. */
function expand(base: string): string[] {
  if (EXACT.test(base)) return [base];
  const js = /\.(js|jsx|mjs|cjs)$/i.exec(base)?.[0];
  if (js) {
    const stem = base.slice(0, -js.length);
    return [...(SOURCES[js.toLowerCase()] ?? []).map((ending) => stem + ending), base];
  }
  const files = base ? [base, ...SCRIPT_ENDINGS.map((ending) => base + ending)] : [];
  return [...files, ...INDEX_ENDINGS.map((name) => (base ? `${base}/${name}` : name))];
}

/** The files an import specifier written in `path` may stand for. Packages have none. */
export function candidatesFor(specifier: string, path: string): string[] {
  const dir = dirOf(path);
  const bases: (string | null)[] = [];
  if (/^\.\.?(\/|$)/.test(specifier)) bases.push(resolve(dir, specifier));
  else if (/^[@~]\//.test(specifier)) {
    // An alias for the source folder of this package or of one above it.
    const rest = specifier.slice(2);
    for (let at = dir; ; at = dirOf(at)) {
      bases.push(resolve(at, "src", rest), resolve(at, rest));
      if (!at) break;
    }
  } else if (/\.(css|scss|sass|less)$/i.test(path) && !/^[/~@]|:/.test(specifier)) bases.push(resolve(dir, specifier));
  return [...new Set(bases.flatMap((base) => (base === null ? [] : expand(base))))];
}

interface Binding {
  local: string;
  /** The name in the other file: `default`, a name, or `*` for the whole module. */
  imported: string;
  specifier: string;
  /** The statement that says so. */
  from: number;
  to: number;
  /** `export … from`: the name is not usable in this file. */
  reexport: boolean;
}

const FROM = /^[ \t]*(import|export)\b(?!\s*\()([^;'"()=]*?)\bfrom\s*(["'])([^"'\n]+)\3/gm;
const REQUIRE = /\b(?:const|let|var)\s+(\{[^}=]*\}|[\p{L}\p{N}_$]+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(["'])([^"'\n]+)\2\s*\)/gu;

/** `a`, `a as b`, `a: b` as the name over there and the name here. */
function renamed(item: string): [string, string] | null {
  const [original, local] = item
    .trim()
    .replace(/^type\s+(?=[\p{L}_$])/u, "")
    .split(/\s+as\s+|\s*:\s*/);
  return original ? [original, local ?? original] : null;
}

function namesOf(clause: string): [string, string][] {
  const text = clause
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
    .trim()
    .replace(/^type\s+(?=[\p{L}_$*{])/u, "");
  const names: [string, string][] = [];
  const space = /\*\s*as\s+([\p{L}\p{N}_$]+)/u.exec(text);
  if (space) names.push(["*", space[1]!]);
  for (const item of /\{([^}]*)\}/.exec(text)?.[1]?.split(",") ?? []) {
    const name = renamed(item);
    if (name) names.push(name);
  }
  const first = /^([\p{L}\p{N}_$]+)\s*(,|$)/u.exec(text)?.[1];
  if (first) names.push(["default", first]);
  return names;
}

function readBindings(value: string): Binding[] {
  const bindings: Binding[] = [];
  const add = (match: RegExpMatchArray, clause: string, specifier: string, reexport: boolean) => {
    const from = match.index ?? 0;
    for (const [imported, local] of namesOf(clause)) {
      bindings.push({ local, imported, specifier, from, to: from + match[0]!.length, reexport });
    }
  };
  for (const match of value.matchAll(FROM)) add(match, match[2]!, match[4]!, match[1] === "export");
  for (const match of value.matchAll(REQUIRE)) {
    const clause = match[1]!;
    // Without braces the whole module lands in one name.
    add(match, clause.startsWith("{") ? clause : `* as ${clause}`, match[3]!, false);
  }
  return bindings;
}

/** The imports of the last text asked about: the pointer asks over and over for the same one. */
let cached: { value: string; bindings: Binding[] } | null = null;

function bindingsOf(value: string): Binding[] {
  if (cached?.value !== value) cached = { value, bindings: readBindings(value) };
  return cached.bindings;
}

/** Whether `column` of a line is inside a comment, or the string it is inside of. */
function contextAt(line: string, column: number, path: string): { comment: boolean; quote: number | null } {
  const hash = /\.(py|pyi|rb|sh|bash|zsh|toml|ya?ml)$/i.test(path);
  const rust = path.endsWith(".rs");
  let quote: number | null = null;
  /** The templates whose `${` is open, with the braces opened since. */
  const templates: { quote: number; braces: number }[] = [];
  for (let i = 0; i < column; i++) {
    const char = line[i]!;
    const next = line[i + 1];
    if (quote !== null) {
      if (char === "\\") i++;
      else if (char === line[quote]) quote = null;
      else if (line[quote] === "`" && char === "$" && next === "{") {
        templates.push({ quote, braces: 0 });
        quote = null;
        i++;
      }
      continue;
    }
    const template = templates[templates.length - 1];
    if (template && char === "{") template.braces++;
    else if (template && char === "}") {
      if (template.braces) template.braces--;
      else {
        quote = template.quote;
        templates.pop();
      }
    } else if (char === '"' || char === "`") quote = i;
    // Not a Rust lifetime, nor an apostrophe in prose.
    else if (char === "'" && !rust && !/\p{L}/u.test(line[i - 1] ?? "")) quote = i;
    else if (hash ? char === "#" : char === "/" && next === "/") return { comment: true, quote: null };
    else if (!hash && char === "/" && next === "*") {
      const close = line.indexOf("*/", i + 2);
      if (close === -1 || close + 1 >= column) return { comment: true, quote: null };
      i = close + 1;
    }
  }
  return { comment: false, quote };
}

/** What `mod name;` in a Rust file may open. */
function moduleFiles(path: string, name: string): string[] {
  const dir = dirOf(path);
  const file = path.slice(path.lastIndexOf("/") + 1, -3);
  const own = ["mod", "lib", "main"].includes(file) ? dir : resolve(dir, file);
  return [...new Set([own, dir])].flatMap((folder) =>
    folder === null ? [] : [resolve(folder, `${name}.rs`)!, resolve(folder, name, "mod.rs")!],
  );
}

/** What is at `offset` of a file's text that can be followed, or null. */
export function targetAt(value: string, offset: number, path: string): Target | null {
  if (offset < 0 || offset >= value.length) return null;
  const lineStart = offset === 0 ? 0 : value.lastIndexOf("\n", offset - 1) + 1;
  const next = value.indexOf("\n", offset);
  const line = value.slice(lineStart, next === -1 ? value.length : next);
  const column = offset - lineStart;
  const { comment, quote } = contextAt(line, column, path);
  if (comment) return null;

  if (quote !== null) {
    if (!/(\bfrom|\bimport|\brequire\s*\(|\bimport\s*\(|@import\s+url\()$/.test(line.slice(0, quote).trimEnd())) return null;
    const close = line.indexOf(line[quote]!, quote + 1);
    if (close === -1 || column >= close) return null;
    const candidates = candidatesFor(line.slice(quote + 1, close), path);
    return {
      start: lineStart + quote + 1,
      end: lineStart + close,
      specifier: true,
      name: null,
      candidates,
      external: candidates.length === 0,
    };
  }

  if (!WORD.test(value[offset]!)) return null;
  let start = offset;
  while (start > 0 && WORD.test(value[start - 1]!)) start--;
  let end = offset + 1;
  while (end < value.length && WORD.test(value[end]!)) end++;
  const word = value.slice(start, end);
  // `...rest` is not a member of anything.
  const member = value[start - 1] === "." && value[start - 2] !== ".";
  if (/^\p{N}/u.test(word) || (!member && keywordsOf(path).has(word))) return null;

  const target = { start, end, specifier: false };
  if (path.endsWith(".rs") && /^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+\s*;/.test(line) && line.includes(`mod ${word}`)) {
    return { ...target, name: null, candidates: moduleFiles(path, word), external: false };
  }

  const bindings = bindingsOf(value);
  let binding: Binding | undefined;
  let name = word;
  if (member) {
    // `space.name`, where `space` is a whole imported module.
    const owner = /([\p{L}\p{N}_$]+)\??\.$/u.exec(value.slice(Math.max(lineStart, start - 80), start))?.[1];
    binding = bindings.find((b) => b.imported === "*" && b.local === owner && !b.reexport);
  } else {
    const inside = (b: Binding) => start >= b.from && start < b.to;
    binding =
      bindings.find((b) => inside(b) && (b.local === word || b.imported === word)) ??
      bindings.find((b) => !b.reexport && b.local === word);
    if (binding) name = binding.imported;
  }
  if (!binding) return { ...target, name: word, candidates: [], external: false };
  const candidates = candidatesFor(binding.specifier, path);
  return { ...target, name: name === "*" ? null : name, candidates, external: candidates.length === 0 };
}
