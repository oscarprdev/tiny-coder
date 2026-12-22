//! Go to definition, by plain string checks: the file an import names, else the
//! lines that declare a name. No language server.

use std::path::Path;

use crate::error::AppResult;
use crate::models::Definition;
use crate::services::files::{resolve_existing, validate_relative};
use crate::services::search::{read_text, rel_path, walker, MAX_WALK};

const MAX_CANDIDATES: usize = 200;
const MAX_RESULTS: usize = 30;
const MAX_LINE_CHARS: usize = 240;
/// How many re-exports are followed from the first file.
const HOPS: u8 = 3;

const KEYWORDS: &[&str] = &[
    "function",
    "const",
    "let",
    "var",
    "class",
    "interface",
    "type",
    "enum",
    "fn",
    "struct",
    "trait",
    "mod",
    "static",
    "def",
    "func",
    "macro_rules!",
];

/// What was clicked, as the editor worked it out.
pub struct Lookup {
    /// The open file.
    pub path: String,
    /// Its text, unsaved changes included.
    pub text: String,
    /// The line of the click, from 1.
    pub line: u32,
    pub name: Option<String>,
    /// Files an import may stand for, best first.
    pub candidates: Vec<String>,
}

pub fn find_definition(root: &Path, lookup: &Lookup) -> AppResult<Vec<Definition>> {
    let root = root.canonicalize()?;
    let open = validate_relative(&lookup.path)?.to_string_lossy().into_owned();
    let name = lookup.name.as_deref().filter(|name| !name.is_empty());

    // Imported: only the file it comes from counts.
    if !lookup.candidates.is_empty() {
        let Some((path, text)) = first_file(&root, &lookup.candidates) else {
            return Ok(Vec::new());
        };
        let found = name.and_then(|name| declared(&root, &path, &text, name, HOPS));
        return Ok(vec![found.unwrap_or_else(|| definition(&path, &text, 0))]);
    }

    let Some(name) = name else {
        return Ok(Vec::new());
    };

    // Declared in the open file: the nearest one at or above the click, else the first below.
    let own = declarations(&lookup.text, name);
    let click = lookup.line.saturating_sub(1) as usize;
    let near = own.iter().rev().find(|&&i| i <= click).or_else(|| own.first());
    if let Some(&index) = near {
        return Ok(vec![definition(&open, &lookup.text, index)]);
    }

    let mut found = Vec::new();
    'files: for entry in walker(&root).flatten().take(MAX_WALK) {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = rel_path(&root, entry.path());
        if path == open || family(&path) != family(&open) {
            continue;
        }
        let Some(text) = read_text(entry.path()) else { continue };
        if !text.contains(name) {
            continue;
        }
        for index in declarations(&text, name) {
            found.push(definition(&path, &text, index));
            if found.len() >= MAX_RESULTS {
                break 'files;
            }
        }
    }
    Ok(found)
}

/// Files that can declare each other's names.
fn family(path: &str) -> &str {
    match path.rsplit('.').next().unwrap_or(path) {
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "vue" | "svelte" => "script",
        "c" | "h" | "cc" | "cpp" | "hpp" => "c",
        "py" | "pyi" => "python",
        other => other,
    }
}

/// The first candidate that is a file of the project, with its text.
fn first_file(root: &Path, candidates: &[String]) -> Option<(String, String)> {
    candidates.iter().take(MAX_CANDIDATES).find_map(|candidate| {
        let clean = validate_relative(candidate).ok()?;
        let full = resolve_existing(root, candidate).ok()?;
        if !full.is_file() {
            return None;
        }
        let text = read_text(&full)?;
        Some((clean.to_string_lossy().into_owned(), text))
    })
}

/// Where `name` is declared in a file, or in what it re-exports.
fn declared(root: &Path, path: &str, text: &str, name: &str, hops: u8) -> Option<Definition> {
    if let Some(&index) = declarations(text, name).first() {
        // `export default Name;` points on to `Name`.
        let exported = text
            .lines()
            .nth(index)
            .filter(|_| name == "default")
            .and_then(|line| line.trim().strip_prefix("export default "))
            .map(|rest| rest.trim_end_matches(';'))
            .filter(|rest| !rest.is_empty() && rest.chars().all(is_word));
        let index = exported
            .and_then(|exported| declarations(text, exported).first().copied())
            .unwrap_or(index);
        return Some(definition(path, text, index));
    }
    if hops == 0 {
        return None;
    }
    reexports(text, name).iter().find_map(|(specifier, original)| {
        let (next, source) = first_file(root, &relative_files(path, specifier))?;
        declared(root, &next, &source, original, hops - 1)
    })
}

fn definition(path: &str, text: &str, index: usize) -> Definition {
    let line = text.lines().nth(index).unwrap_or("").trim();
    Definition {
        path: path.to_string(),
        line: index as u32 + 1,
        text: line.chars().take(MAX_LINE_CHARS).collect(),
    }
}

/// The indexes of the lines that declare `name`.
fn declarations(text: &str, name: &str) -> Vec<usize> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| declares(line, name))
        .map(|(index, _)| index)
        .collect()
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '$'
}

fn declares(line: &str, name: &str) -> bool {
    let line = line.trim_start();
    if ["//", "/*", "*", "import "].iter().any(|start| line.starts_with(*start)) {
        return false;
    }
    if name == "default" {
        return line.starts_with("export default");
    }
    let pattern = destructured(line);
    line.match_indices(name).any(|(at, _)| {
        let before = &line[..at];
        let after = &line[at + name.len()..];
        if before.chars().next_back().is_some_and(is_word) || after.chars().next().is_some_and(is_word) {
            return false;
        }
        if pattern.is_some_and(|(from, to)| at >= from && at < to) {
            // In `{ a: b }` the name declared is `b`.
            return !after.trim_start().starts_with(':');
        }
        // A Go method has its receiver between `func` and the name.
        after_keyword(before) || (line.starts_with("func (") && before.trim_end().ends_with(')'))
    })
}

fn after_keyword(before: &str) -> bool {
    let trimmed = before.trim_end();
    let spaced = trimmed.len() < before.len();
    // `function* name` and `function *name`.
    let head = trimmed.trim_end_matches('*');
    if head.len() == trimmed.len() && !spaced {
        return false;
    }
    let mut words = head.split_whitespace().rev();
    let mut last = words.next();
    if last == Some("mut") {
        last = words.next();
    }
    last.is_some_and(|word| KEYWORDS.contains(&word))
}

/// The byte range inside a `const { … }` or `const [ … ]` pattern written on one line.
fn destructured(line: &str) -> Option<(usize, usize)> {
    let rest = line.strip_prefix("export ").unwrap_or(line);
    let rest = ["const ", "let ", "var "]
        .iter()
        .find_map(|keyword| rest.strip_prefix(*keyword))?;
    let close = match rest.chars().next()? {
        '{' => '}',
        '[' => ']',
        _ => return None,
    };
    let from = line.len() - rest.len() + 1;
    let to = from + rest[1..].find(close)?;
    Some((from, to))
}

/// The string a text starts with.
fn quoted(text: &str) -> Option<String> {
    let text = text.trim_start();
    let quote = text.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let (inner, _) = text[1..].split_once(quote)?;
    Some(inner.to_string())
}

/// `export * from` and `export { … } from`: where `name` may come from, and its name there.
fn reexports(text: &str, name: &str) -> Vec<(String, String)> {
    let mut named = Vec::new();
    let mut all = Vec::new();
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        if !line.starts_with("export ") {
            continue;
        }
        let rest = text[start + "export ".len()..].trim_start();
        let rest = rest.strip_prefix("type ").unwrap_or(rest).trim_start();
        if let Some(after) = rest.strip_prefix('*') {
            if let Some(specifier) = after.trim_start().strip_prefix("from").and_then(quoted) {
                all.push((specifier, name.to_string()));
            }
        } else if let Some(after) = rest.strip_prefix('{') {
            let Some((names, after)) = after.split_once('}') else { continue };
            let Some(specifier) = after.trim_start().strip_prefix("from").and_then(quoted) else { continue };
            for item in names.split(',') {
                let mut words = item.split_whitespace().filter(|word| *word != "type");
                let Some(original) = words.next() else { continue };
                let exported = match (words.next(), words.next()) {
                    (Some("as"), Some(alias)) => alias,
                    _ => original,
                };
                if exported == name {
                    named.push((specifier.clone(), original.to_string()));
                }
            }
        }
    }
    // The ones that name it first.
    named.extend(all);
    named
}

/// The files a relative specifier written in `from` may stand for.
fn relative_files(from: &str, specifier: &str) -> Vec<String> {
    if !specifier.starts_with('.') {
        return Vec::new();
    }
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    for part in specifier.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Vec::new();
                }
            }
            other => parts.push(other),
        }
    }
    let base = parts.join("/");
    let mut files = Vec::new();
    if let Some(stem) = base.strip_suffix(".js") {
        files.push(format!("{stem}.ts"));
        files.push(format!("{stem}.tsx"));
    }
    files.push(base.clone());
    for ending in [".ts", ".tsx", ".d.ts", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"] {
        files.push(format!("{base}{ending}").trim_start_matches('/').to_string());
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarations_by_word() {
        assert!(declares("export async function load() {", "load"));
        assert!(declares("pub(crate) struct Lookup {", "Lookup"));
        assert!(declares("const { a, b: c } = value;", "c"));
        assert!(!declares("const { a, b: c } = value;", "b"));
        assert!(declares("func (s *Server) Handle(w Writer) {", "Handle"));
        assert!(!declares("import type { Root } from \"./types\";", "Root"));
        assert!(!declares("loadAll();", "load"));
        assert!(!declares("const loader = 1;", "load"));
    }

    #[test]
    fn follows_reexports() {
        let text = "export * from \"./a\";\nexport {\n  one,\n  two as three,\n} from './b';\n";
        assert_eq!(
            reexports(text, "three"),
            vec![("./b".to_string(), "two".to_string()), ("./a".to_string(), "three".to_string())]
        );
        assert!(relative_files("src/lib/index.ts", "./b").contains(&"src/lib/b.ts".to_string()));
        assert!(relative_files("index.ts", "../b").is_empty());
    }
}
