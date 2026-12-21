//! Reads the `claude -p --output-format stream-json` lines as turn progress: reply text as it
//! is written, and the steps the agent takes (reads, edits, commands, thoughts) with what
//! they returned. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::time::Instant;

use serde_json::Value;

use crate::models::{StepKind, ToolStep, TurnEvent};

/// Longest tool output or edited text kept; the chat only needs a preview.
const CLIP: usize = 4000;

/// Longest target taken from an unknown tool's input; it is saved with the thread.
const TARGET_CLIP: usize = 200;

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

/// Turns stream lines into events. Keeps what spans lines: when a thought started and when
/// each tool call was shown (which also tells the ones already shown).
#[derive(Default)]
pub struct StreamParser {
    thinking_since: Option<Instant>,
    started: HashMap<String, Instant>,
    thoughts: usize,
}

impl StreamParser {
    /// The events one line carries, in order. A sub-agent's line (it names the call that
    /// launched it) only yields its tool calls and their results: its text and thoughts are not
    /// the reply. Everything else is ignored.
    pub fn feed(&mut self, line: &str) -> Vec<TurnEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let parent = v["parent_tool_use_id"].as_str();
        match v["type"].as_str() {
            Some("stream_event") if parent.is_none() => {
                self.stream_event(&v["event"]).into_iter().collect()
            }
            Some("assistant") => self.assistant(&v["message"], parent),
            Some("user") => self.tool_results(&v["message"]["content"], &v["tool_use_result"]),
            _ => Vec::new(),
        }
    }

    /// Partial messages: live text, a new message, and the moment a thought starts.
    fn stream_event(&mut self, event: &Value) -> Option<TurnEvent> {
        match event["type"].as_str()? {
            "message_start" => Some(TurnEvent::Reset),
            "content_block_start" if event["content_block"]["type"] == "thinking" => {
                self.thinking_since = Some(Instant::now());
                None
            }
            "content_block_delta" if event["delta"]["type"] == "text_delta" => {
                let text = event["delta"]["text"].as_str().filter(|t| !t.is_empty())?;
                Some(TurnEvent::Delta {
                    text: text.to_string(),
                })
            }
            _ => None,
        }
    }

    /// A finished block of the agent's message: text, a thought or a tool call.
    /// Under `parent` (a sub-agent's line) only the tool calls count.
    fn assistant(&mut self, message: &Value, parent: Option<&str>) -> Vec<TurnEvent> {
        let Some(blocks) = message["content"].as_array() else {
            return Vec::new();
        };
        let mut events = Vec::new();
        for block in blocks {
            match block["type"].as_str() {
                Some("text") if parent.is_none() => {
                    let text = block["text"].as_str().unwrap_or_default().trim();
                    if !text.is_empty() {
                        events.push(TurnEvent::Text {
                            text: text.to_string(),
                        });
                    }
                }
                Some("thinking") if parent.is_none() => {
                    let ms = self
                        .thinking_since
                        .take()
                        .map(|t| t.elapsed().as_millis() as u64);
                    self.thoughts += 1;
                    events.push(TurnEvent::Step {
                        step: ToolStep {
                            id: format!("thought-{}", self.thoughts),
                            kind: StepKind::Thought,
                            name: "Thinking".into(),
                            target: String::new(),
                            old_text: None,
                            new_text: None,
                            // Nothing to wait for: a thought is over once it is shown.
                            output: Some(String::new()),
                            is_error: false,
                            duration_ms: ms,
                            parent_id: None,
                            detail: None,
                        },
                    });
                }
                Some("tool_use") => {
                    let id = block["id"].as_str().unwrap_or_default().to_string();
                    if self.started.contains_key(&id) {
                        continue;
                    }
                    self.started.insert(id.clone(), Instant::now());
                    let name = block["name"].as_str().unwrap_or_default();
                    let mut step = tool_step(id, name, &block["input"]);
                    step.parent_id = parent.map(str::to_string);
                    events.push(TurnEvent::Step { step });
                }
                _ => {}
            }
        }
        events
    }

    /// The results the agent got back for its tool calls, with how long each call took.
    fn tool_results(&self, content: &Value, tool_use_result: &Value) -> Vec<TurnEvent> {
        let Some(blocks) = content.as_array() else {
            return Vec::new();
        };
        let results: Vec<&Value> = blocks
            .iter()
            .filter(|b| b["type"] == "tool_result")
            .collect();
        // A sub-agent's block text is wrapped in harness notices; its report comes clean here.
        let report = match results.as_slice() {
            [_] if !tool_use_result["agentId"].is_null() => tool_use_result["content"]
                .as_array()
                .map(|_| result_text(&tool_use_result["content"])),
            _ => None,
        };
        results
            .into_iter()
            .filter_map(|b| {
                let id = b["tool_use_id"].as_str()?.to_string();
                let duration_ms = self
                    .started
                    .get(&id)
                    .map(|t| t.elapsed().as_millis() as u64);
                Some(TurnEvent::StepResult {
                    id,
                    output: clip(&report.clone().unwrap_or_else(|| result_text(&b["content"]))),
                    is_error: b["is_error"].as_bool().unwrap_or(false),
                    duration_ms,
                })
            })
            .collect()
    }
}

/// A result's content is a string, or a list of blocks of which only the text is kept.
fn result_text(content: &Value) -> String {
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

/// A tool call as a row: what kind of step it is and what it acted on.
fn tool_step(id: String, name: &str, input: &Value) -> ToolStep {
    let text = |key: &str| input[key].as_str().unwrap_or_default().to_string();
    let (kind, target, old_text, new_text) = match name {
        "Read" | "NotebookRead" => (StepKind::Read, text("file_path"), None, None),
        "Edit" => (
            StepKind::Edit,
            text("file_path"),
            Some(clip(&text("old_string"))),
            Some(clip(&text("new_string"))),
        ),
        "MultiEdit" => {
            let join = |key: &str| {
                let parts: Vec<&str> = input["edits"]
                    .as_array()
                    .map(|edits| edits.iter().filter_map(|e| e[key].as_str()).collect())
                    .unwrap_or_default();
                clip(&parts.join("\n"))
            };
            (
                StepKind::Edit,
                text("file_path"),
                Some(join("old_string")),
                Some(join("new_string")),
            )
        }
        "NotebookEdit" => (
            StepKind::Edit,
            text("notebook_path"),
            None,
            Some(clip(&text("new_source"))),
        ),
        "Write" => (
            StepKind::Write,
            text("file_path"),
            None,
            Some(clip(&text("content"))),
        ),
        "Bash" => (StepKind::Run, text("command"), None, None),
        "Grep" | "Glob" => (StepKind::Search, text("pattern"), None, None),
        "WebFetch" => (StepKind::Web, text("url"), None, None),
        "WebSearch" => (StepKind::Web, text("query"), None, None),
        "Task" | "Agent" => (StepKind::Agent, text("description"), None, None),
        _ => (StepKind::Other, input_target(input), None, None),
    };
    let detail = match name {
        "Task" | "Agent" => text("subagent_type"),
        "Bash" => text("description"),
        "Grep" => Some(text("path"))
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| text("glob")),
        "Glob" => text("path"),
        _ => String::new(),
    };
    ToolStep {
        id,
        kind,
        name: name.to_string(),
        target,
        old_text,
        new_text,
        output: None,
        is_error: false,
        duration_ms: None,
        parent_id: None,
        detail: Some(detail).filter(|d| !d.is_empty()),
    }
}

/// What an unknown tool (an MCP tool, a skill...) acted on: the first line of the first common
/// input key that has text, or nothing.
fn input_target(input: &Value) -> String {
    TARGET_KEYS
        .iter()
        .filter_map(|key| input[key].as_str())
        .filter_map(|text| text.trim().lines().next())
        .find(|line| !line.is_empty())
        .map(|line| clip_at(line, TARGET_CLIP))
        .unwrap_or_default()
}

/// At most `CLIP` characters, with an ellipsis when something was cut.
fn clip(text: &str) -> String {
    clip_at(text, CLIP)
}

/// At most `max` characters, with an ellipsis when something was cut.
fn clip_at(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(parser: &mut StreamParser, line: &str) -> Vec<TurnEvent> {
        parser.feed(line)
    }

    #[test]
    fn stream_events_become_text_deltas_and_resets() {
        let mut p = StreamParser::default();
        let delta = r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert_eq!(
            feed(&mut p, delta),
            vec![TurnEvent::Delta { text: "Hi".into() }]
        );
        let start = r#"{"type":"stream_event","event":{"type":"message_start"}}"#;
        assert_eq!(feed(&mut p, start), vec![TurnEvent::Reset]);
        // A sub-agent's stream events are not part of the reply.
        let sub_agent = delta.replace("null", "\"toolu_1\"");
        assert!(feed(&mut p, &sub_agent).is_empty());
        assert!(feed(&mut p, "not json").is_empty());
    }

    #[test]
    fn finished_blocks_become_text_and_steps() {
        let mut p = StreamParser::default();
        let text = r#"{"type":"assistant","parent_tool_use_id":null,"message":{"id":"msg_1","content":[{"type":"text","text":" Reading it. "}]}}"#;
        assert_eq!(
            feed(&mut p, text),
            vec![TurnEvent::Text {
                text: "Reading it.".into()
            }]
        );
        let read = r#"{"type":"assistant","message":{"id":"msg_1","content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"/a/b/c.ts"}}]}}"#;
        let events = feed(&mut p, read);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.kind, StepKind::Read);
        assert_eq!(step.target, "/a/b/c.ts");
        assert_eq!(step.output, None);
    }

    #[test]
    fn edits_keep_their_old_and_new_text() {
        let edit = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"t","name":"Edit","input":{"file_path":"/x.rs","old_string":"a","new_string":"b"}}]}}"#;
        let events = StreamParser::default().feed(edit);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.kind, StepKind::Edit);
        assert_eq!(step.old_text.as_deref(), Some("a"));
        assert_eq!(step.new_text.as_deref(), Some("b"));
    }

    #[test]
    fn a_thought_is_a_finished_step() {
        let mut p = StreamParser::default();
        let start = r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"thinking"}}}"#;
        assert!(feed(&mut p, start).is_empty());
        let thought = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"thinking","thinking":""}]}}"#;
        let events = feed(&mut p, thought);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.kind, StepKind::Thought);
        assert_eq!(step.output.as_deref(), Some(""));
        assert!(step.duration_ms.is_some());
    }

    #[test]
    fn results_match_their_step_by_id() {
        let mut p = StreamParser::default();
        let plain = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_1","type":"tool_result","content":"ok"}]}}"#;
        assert_eq!(
            feed(&mut p, plain),
            vec![TurnEvent::StepResult {
                id: "toolu_1".into(),
                output: "ok".into(),
                is_error: false,
                duration_ms: None
            }]
        );
        let blocks = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_2","type":"tool_result","is_error":true,"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}]}}"#;
        assert_eq!(
            feed(&mut p, blocks),
            vec![TurnEvent::StepResult {
                id: "toolu_2".into(),
                output: "a\nb".into(),
                is_error: true,
                duration_ms: None
            }]
        );
    }

    #[test]
    fn long_output_is_clipped() {
        let long = "x".repeat(CLIP + 10);
        let clipped = clip(&long);
        assert_eq!(clipped.chars().count(), CLIP + 1);
        assert!(clipped.ends_with('…'));
        assert_eq!(clip("short"), "short");
    }
}
