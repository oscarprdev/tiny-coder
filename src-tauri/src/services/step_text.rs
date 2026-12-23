//! What a step keeps of a tool call: what the tool acted on and what it returned, short enough to be
//! saved with the thread. Shared by the parsers of the CLIs' streams. Plain Rust, no Tauri types.

use serde_json::Value;

/// Longest tool output or edited text kept; the chat only needs a preview.
pub(crate) const CLIP: usize = 4000;

/// Longest report or text of a sub-agent kept: it is an answer to read, not a preview.
pub(crate) const REPORT_CLIP: usize = 12_000;

/// Longest target taken from an unknown tool's input.
pub(crate) const TARGET_CLIP: usize = 200;

/// Input keys that usually say what an unknown tool acted on, best first.
const TARGET_KEYS: [&str; 10] = [
    "description",
    "query",
    "skill",
    "path",
    "file_path",
    "url",
    "command",
    "name",
    "title",
    "prompt",
];

/// What an unknown tool (an MCP tool, a skill...) acted on: the first line of the first common
/// input key that has text, or nothing.
pub(crate) fn input_target(input: &Value) -> String {
    TARGET_KEYS
        .iter()
        .filter_map(|key| input[key].as_str())
        .filter_map(|text| text.trim().lines().next())
        .find(|line| !line.is_empty())
        .map(|line| clip_at(line, TARGET_CLIP))
        .unwrap_or_default()
}

/// A result's content is a string, or a list of blocks of which only the text is kept.
pub(crate) fn result_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// At most `max` characters, with an ellipsis when something was cut.
pub(crate) fn clip_at(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_output_is_clipped() {
        let long = "x".repeat(CLIP + 10);
        let clipped = clip_at(&long, CLIP);
        assert_eq!(clipped.chars().count(), CLIP + 1);
        assert!(clipped.ends_with('…'));
        assert_eq!(clip_at("short", CLIP), "short");
    }
}
