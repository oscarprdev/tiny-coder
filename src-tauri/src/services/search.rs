//! Project search: fuzzy file names and plain-text content. Walks respect
//! `.gitignore` and skip hidden entries, so `node_modules`, `target` and
//! `.git` never show up in a normal project.

use std::fs;
use std::io::Read;
use std::path::Path;

use ignore::WalkBuilder;

use crate::error::AppResult;
use crate::models::{FileMatch, TextMatch};
use crate::services::files::is_binary;

/// Files visited per walk, so a huge tree can't stall the app.
pub const MAX_WALK: usize = 60_000;
/// Files larger than this are not searched for text.
const MAX_TEXT_BYTES: u64 = 1024 * 1024;
const MAX_LINE_CHARS: usize = 240;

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
