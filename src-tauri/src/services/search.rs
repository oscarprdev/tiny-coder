//! Project search: fuzzy file names and plain-text content. Walks respect
//! `.gitignore` and skip hidden entries, so `node_modules`, `target` and
//! `.git` never show up in a normal project.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::Path;

use ignore::WalkBuilder;

use crate::error::AppResult;
use crate::models::{FileMatch, TextMatch};
use crate::services::files::{is_binary, resolve_existing, validate_relative};

/// Files visited per walk, so a huge tree can't stall the app.
pub const MAX_WALK: usize = 60_000;
/// Files larger than this are not searched for text.
const MAX_TEXT_BYTES: u64 = 1024 * 1024;
const MAX_LINE_CHARS: usize = 240;
/// Names looked for at once; `store/fileMentions.ts` sends no more.
const MAX_NAMES: usize = 100;
/// Files offered for a name several have.
const MAX_LOCATED: usize = 10;

/// The text of a file worth searching: not too large, not binary.
pub fn read_text(path: &Path) -> Option<String> {
    if fs::metadata(path).ok()?.len() > MAX_TEXT_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if is_binary(&bytes) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn walker(root: &Path) -> ignore::Walk {
    WalkBuilder::new(root)
        .hidden(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .follow_links(false)
        .build()
}

pub fn rel_path(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// Scores `query` as an in-order subsequence of `path` (case-insensitive).
/// Returns the score and the matched char positions, or `None` for no match.
/// Higher is better: consecutive chars, word starts and the file name count more.
fn fuzzy(path: &str, query: &[char]) -> Option<(i32, Vec<u32>)> {
    let chars: Vec<char> = path.chars().collect();
    let name_start = path.rfind('/').map(|i| path[..i].chars().count() + 1).unwrap_or(0);
    let mut positions = Vec::with_capacity(query.len());
    let mut score = 0i32;
    let mut qi = 0usize;
    let mut last: Option<usize> = None;

    for (i, c) in chars.iter().enumerate() {
        if qi >= query.len() {
            break;
        }
        if c.to_lowercase().eq(query[qi].to_lowercase()) {
            let mut gain = 1;
            if i > 0 && last == Some(i - 1) {
                gain += 6;
            }
            let boundary = i == 0 || matches!(chars[i - 1], '/' | '.' | '_' | '-' | ' ');
            if boundary {
                gain += 5;
            }
            if i >= name_start {
                gain += 4;
            }
            if let Some(l) = last {
                // Long gaps mean a scattered, less likely match.
                gain -= ((i - l - 1) as i32 / 8).min(3);
            }
            score += gain;
            positions.push(i as u32);
            last = Some(i);
            qi += 1;
        }
    }
    if qi < query.len() {
        return None;
    }
    // Prefer shorter paths and matches that start the file name.
    score -= (chars.len() as i32) / 20;
    if positions.first().copied() == Some(name_start as u32) {
        score += 8;
    }
    Some((score, positions))
}

pub fn search_files(root: &Path, query: &str, limit: usize) -> AppResult<Vec<FileMatch>> {
    let root = root.canonicalize()?;
    let query: Vec<char> = query.trim().chars().collect();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let mut hits: Vec<(i32, FileMatch)> = Vec::new();
    for entry in walker(&root).flatten().take(MAX_WALK) {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = rel_path(&root, entry.path());
        if let Some((score, positions)) = fuzzy(&path, &query) {
            let name = path.rsplit('/').next().unwrap_or(&path).to_string();
            hits.push((score, FileMatch { path, name, positions }));
        }
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.len().cmp(&b.1.path.len())));
    Ok(hits.into_iter().take(limit).map(|(_, m)| m).collect())
}

pub fn search_text(root: &Path, query: &str, limit: usize) -> AppResult<Vec<TextMatch>> {
    let root = root.canonicalize()?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut hits = Vec::new();
    let mut buf = Vec::new();
    'files: for entry in walker(&root).flatten().take(MAX_WALK) {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_TEXT_BYTES {
            continue;
        }
        buf.clear();
        let Ok(mut file) = fs::File::open(entry.path()) else { continue };
        if file.read_to_end(&mut buf).is_err() || is_binary(&buf) {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        let path = rel_path(&root, entry.path());
        for (i, line) in text.lines().enumerate() {
            let lower = line.to_lowercase();
            let Some(byte_col) = lower.find(&needle) else { continue };
            let col = lower[..byte_col].chars().count() as u32;
            hits.push(TextMatch {
                path: path.clone(),
                line: i as u32 + 1,
                col,
                text: clip_line(line, col as usize),
            });
            if hits.len() >= limit {
                break 'files;
            }
        }
    }
    Ok(hits)
}

/// The files each name may mean, one list per name: the file at that path, else every file
/// whose path ends in it.
pub fn locate_files(root: &Path, names: &[String]) -> AppResult<Vec<Vec<String>>> {
    let root = root.canonicalize()?;
    let mut found: Vec<Vec<String>> = vec![Vec::new(); names.len()];
    // What the walk looks for, by lowercased file name, so a file costs one lookup.
    let mut wanted: HashMap<String, Vec<(usize, String)>> = HashMap::new();
    for (i, name) in names.iter().enumerate().take(MAX_NAMES) {
        // A path outside the folder is just no match: the other names still count.
        let Ok(clean) = validate_relative(name) else { continue };
        // Asked for by path, so hidden and ignored files count, which the walk skips.
        if let Ok(full) = resolve_existing(&root, name) {
            if full.is_file() {
                found[i] = vec![rel_path(&root, &full)];
                continue;
            }
        }
        let path = rel_path(Path::new(""), &clean);
        let Some(file) = clean.file_name() else { continue };
        wanted.entry(file.to_string_lossy().to_lowercase()).or_default().push((i, path));
    }

    if !wanted.is_empty() {
        for entry in walker(&root).flatten().take(MAX_WALK) {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let file = entry.file_name().to_string_lossy().to_lowercase();
            let Some(names) = wanted.get(&file) else { continue };
            let path = rel_path(&root, entry.path());
            let lower = path.to_lowercase();
            for (i, name) in names {
                if ends_with_path(&lower, &name.to_lowercase()) {
                    found[*i].push(path.clone());
                }
            }
        }
        for (i, name) in wanted.values().flatten() {
            let paths = &mut found[*i];
            if paths.iter().any(|path| ends_with_path(path, name)) {
                paths.retain(|path| ends_with_path(path, name));
            }
            paths.sort_by(|a, b| a.chars().count().cmp(&b.chars().count()).then_with(|| a.cmp(b)));
            paths.truncate(MAX_LOCATED);
        }
    }
    Ok(found)
}

/// Whether `path` ends in the whole segments of `tail`.
fn ends_with_path(path: &str, tail: &str) -> bool {
    path.strip_suffix(tail).is_some_and(|head| head.is_empty() || head.ends_with('/'))
}

/// Keeps the match visible in a long line by trimming far-away text.
fn clip_line(line: &str, col: usize) -> String {
    let trimmed = line.trim_start();
    let lead = line.chars().count() - trimmed.chars().count();
    let col = col.saturating_sub(lead);
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= MAX_LINE_CHARS {
        return trimmed.to_string();
    }
    let start = col.saturating_sub(MAX_LINE_CHARS / 3);
    let end = (start + MAX_LINE_CHARS).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(&chars[start..end]);
    if end < chars.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn with(files: &[&str]) -> Self {
            let dir = std::env::temp_dir().join(format!("tiny-coder-locate-{}", uuid::Uuid::new_v4()));
            for file in files {
                let path = dir.join(file);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "x").unwrap();
            }
            TempDir(dir)
        }

        fn locate(&self, names: &[&str]) -> Vec<Vec<String>> {
            let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
            locate_files(&self.0, &names).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_path_from_the_root_is_the_whole_answer() {
        let dir = TempDir::with(&["src/a.ts", "other/src/a.ts"]);
        assert_eq!(dir.locate(&["src/a.ts", "./src/a.ts"]), [["src/a.ts"], ["src/a.ts"]]);
        // Real case, where the file system ignores it.
        assert_eq!(dir.locate(&["SRC/A.ts"])[0][0].to_lowercase(), "src/a.ts");
        #[cfg(target_os = "macos")]
        assert_eq!(dir.locate(&["SRC/A.ts"]), [["src/a.ts"]]);
    }

    #[test]
    fn a_nested_file_matches_by_whole_segments() {
        let dir = TempDir::with(&["src/components/chat/Markdown.tsx", "src/xchat/Markdown.tsx"]);
        assert_eq!(dir.locate(&["chat/Markdown.tsx"]), [["src/components/chat/Markdown.tsx"]]);
        assert_eq!(dir.locate(&["hat/Markdown.tsx", "down.tsx"]), [Vec::<String>::new(), Vec::new()]);
    }

    #[test]
    fn case_is_ignored_unless_a_file_has_it() {
        let dir = TempDir::with(&["a/Button.tsx", "b/button.tsx"]);
        assert_eq!(dir.locate(&["BUTTON.tsx"]), [["a/Button.tsx", "b/button.tsx"]]);
        assert_eq!(dir.locate(&["Button.tsx"]), [["a/Button.tsx"]]);
        assert_eq!(dir.locate(&["button.tsx"]), [["b/button.tsx"]]);
    }

    #[test]
    fn several_matches_are_shortest_first_and_capped() {
        let files: Vec<String> = (10..22).map(|i| format!("d{i}/mod.rs")).collect();
        let mut files: Vec<&str> = files.iter().map(String::as_str).collect();
        files.extend(["deeper/nested/mod.rs", "z/mod.rs"]);
        let dir = TempDir::with(&files);
        let found = dir.locate(&["mod.rs"]);
        assert_eq!(found[0].len(), MAX_LOCATED);
        assert_eq!(found[0][..3], ["z/mod.rs", "d10/mod.rs", "d11/mod.rs"]);
    }

    #[test]
    fn a_hidden_or_ignored_file_is_found_by_its_path_only() {
        let dir = TempDir::with(&[".github/ci.yml", "out/build.js", ".ignore"]);
        fs::write(dir.0.join(".ignore"), "out/\n").unwrap();
        assert_eq!(dir.locate(&[".github/ci.yml", "out/build.js"]), [[".github/ci.yml"], ["out/build.js"]]);
        assert_eq!(dir.locate(&["ci.yml", "build.js"]), [Vec::<String>::new(), Vec::new()]);
    }

    #[test]
    fn a_path_outside_is_no_match_and_spoils_nothing() {
        let dir = TempDir::with(&["root/a.ts", "secret.ts"]);
        let root = dir.0.join("root");
        let outside = dir.0.join("secret.ts").to_string_lossy().into_owned();
        let names = ["../secret.ts".to_string(), outside, String::new(), "a.ts".to_string()];
        let found = locate_files(&root, &names).unwrap();
        assert_eq!(found, [vec![], vec![], vec![], vec!["a.ts".to_string()]]);
    }

    #[test]
    fn results_follow_the_names() {
        let dir = TempDir::with(&["x/one.rs", "two.rs"]);
        assert_eq!(
            dir.locate(&["two.rs", "none.rs", "one.rs", "two.rs"]),
            [vec!["two.rs"], vec![], vec!["x/one.rs"], vec!["two.rs"]]
        );
        let many = vec!["two.rs"; MAX_NAMES + 1];
        let found = dir.locate(&many);
        assert_eq!(found.len(), MAX_NAMES + 1);
        assert!(found[MAX_NAMES].is_empty());
    }
}
