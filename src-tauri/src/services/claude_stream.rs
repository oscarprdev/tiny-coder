//! Reads the `claude -p --output-format stream-json` lines as turn progress: reply text as it
//! is written, the steps the agent takes (reads, edits, commands, thoughts) with what they
//! returned, how far its sub-agents are and its checklist. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::time::Instant;

use serde_json::Value;

use crate::models::{ModelUsage, StepKind, StepProgress, ToolStep, TurnEvent};
use crate::services::claude_tasks::{is_task_tool, TaskList};
use crate::services::claude_usage::UsageCounter;

/// Longest tool output or edited text kept; the chat only needs a preview.
const CLIP: usize = 4000;

/// The same for a step inside a sub-agent. They come by the hundred and are saved with the thread.
const NESTED_CLIP: usize = 800;

/// Longest sub-agent report kept: it is an answer to read, not a preview.
const REPORT_CLIP: usize = 12_000;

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

/// The tool some sub-agents hand their report over with.
const HANDBACK_TOOL: &str = "SubagentHandback";

/// How the run ended, from its last `result` line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunResult {
    pub text: String,
    pub is_error: bool,
}

/// A tool call shown as a row.
struct Call {
    started: Instant,
    kind: StepKind,
    /// Made by a sub-agent, not by the agent itself.
    nested: bool,
    /// What a sub-agent said last; its report, once it is over.
    report: Option<String>,
    /// The report was handed over, so later remarks do not replace it.
    handed_back: bool,
}

/// Turns stream lines into events. Keeps what spans lines: when a thought started, the tool
/// calls shown so far (which also tells the ones already shown), which call each background
/// task belongs to and the checklist.
#[derive(Default)]
pub struct StreamParser {
    thinking_since: Option<Instant>,
    thoughts: usize,
    /// How many texts of sub-agents were shown, to number them.
    nested_texts: usize,
    calls: HashMap<String, Call>,
    background: HashMap<String, String>,
    tasks: TaskList,
    session_id: Option<String>,
    result: Option<RunResult>,
    usage: UsageCounter,
}

impl StreamParser {
    /// The events one line carries, in order. A sub-agent's line (it names the call that
    /// launched it) yields steps under that call: its tool calls, their results and what it
    /// says, which is not the reply. Its thoughts are not shown. Everything else is ignored.
    pub fn feed(&mut self, line: &str) -> Vec<TurnEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        self.usage.feed(&v);
        let parent = v["parent_tool_use_id"].as_str();
        match v["type"].as_str() {
            Some("stream_event") if parent.is_none() => {
                self.stream_event(&v["event"]).into_iter().collect()
            }
            Some("assistant") => self.assistant(&v["message"], parent),
            Some("user") => self.tool_results(&v["message"]["content"], &v["tool_use_result"]),
            Some("system") => self.system(&v),
            Some("result") => {
                self.end(&v);
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// The conversation this run belongs to. Known from its first line, so a turn that is
    /// stopped or fails can still be continued.
    pub fn session_id(&self) -> Option<String> {
        self.session_id.clone()
    }

    /// How the run ended. A run that waited for background work has several results; the last
    /// one is the answer.
    pub fn result(&self) -> Option<&RunResult> {
        self.result.as_ref()
    }

    /// The tokens this run used so far, per model.
    pub fn usage(&self) -> Vec<ModelUsage> {
        self.usage.totals()
    }

    fn end(&mut self, v: &Value) {
        if let Some(id) = v["session_id"].as_str() {
            self.session_id = Some(id.to_string());
        }
        let text = v["result"]
            .as_str()
            .or_else(|| v["errors"][0].as_str())
            .unwrap_or_default();
        self.result = Some(RunResult {
            text: text.trim().to_string(),
            is_error: v["is_error"].as_bool().unwrap_or(false),
        });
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

    /// What Claude Code says about the run itself: the session, its background tasks (a
    /// sub-agent runs as one) and why it is waiting.
    fn system(&mut self, v: &Value) -> Vec<TurnEvent> {
        match v["subtype"].as_str() {
            Some("init") => {
                self.session_id = v["session_id"].as_str().map(String::from);
                Vec::new()
            }
            Some("task_started") => {
                if let (Some(task), Some(call)) = (v["task_id"].as_str(), v["tool_use_id"].as_str())
                {
                    self.background.insert(task.to_string(), call.to_string());
                }
                Vec::new()
            }
            Some("task_progress") => self
                .task_call(v)
                .and_then(|id| progress_event(id, &v["usage"]))
                .into_iter()
                .collect(),
            Some("task_notification") => self.task_over(v),
            Some("api_retry") => {
                let text = match (v["attempt"].as_u64(), v["max_retries"].as_u64()) {
                    (Some(n), Some(max)) => format!("Retrying ({n} of {max})"),
                    _ => "Retrying".into(),
                };
                vec![TurnEvent::Notice { text }]
            }
            Some("status") if v["status"] == "compacting" => vec![TurnEvent::Notice {
                text: "Summarizing context".into(),
            }],
            _ => Vec::new(),
        }
    }

    /// The row a background task belongs to, if it has one.
    fn task_call(&self, v: &Value) -> Option<String> {
        v["tool_use_id"]
            .as_str()
            .or_else(|| {
                let task = v["task_id"].as_str()?;
                self.background.get(task).map(String::as_str)
            })
            .filter(|id| self.calls.contains_key(*id))
            .map(String::from)
    }

    /// A background task is over: this is when a sub-agent's row gets its report. The row of a
    /// background command closed when it was launched, so only a failure changes it.
    fn task_over(&self, v: &Value) -> Vec<TurnEvent> {
        let Some((id, call)) = self
            .task_call(v)
            .and_then(|id| self.calls.get(&id).map(|call| (id, call)))
        else {
            return Vec::new();
        };
        // A sub-agent that was stopped did not finish either.
        let failed =
            v["status"] == "failed" || (v["status"] == "stopped" && call.kind == StepKind::Agent);
        if call.kind != StepKind::Agent && !failed {
            return Vec::new();
        }
        let summary = v["summary"].as_str().unwrap_or_default();
        let output = match &call.report {
            Some(report) if !failed => report.as_str(),
            _ => summary,
        };
        let mut events: Vec<TurnEvent> = progress_event(id.clone(), &v["usage"])
            .into_iter()
            .collect();
        events.push(TurnEvent::StepResult {
            id,
            output: clip_at(output, REPORT_CLIP),
            is_error: failed,
            duration_ms: Some(call.started.elapsed().as_millis() as u64),
        });
        events
    }

    /// A finished block of the agent's message: text, a thought or a tool call.
    /// Under `parent` (a sub-agent's line) thoughts are left out.
    fn assistant(&mut self, message: &Value, parent: Option<&str>) -> Vec<TurnEvent> {
        let Some(blocks) = message["content"].as_array() else {
            return Vec::new();
        };
        let mut events = Vec::new();
        for block in blocks {
            match block["type"].as_str() {
                Some("text") => {
                    let text = block["text"].as_str().unwrap_or_default().trim();
                    if text.is_empty() {
                        continue;
                    }
                    match parent {
                        None => events.push(TurnEvent::Text {
                            text: text.to_string(),
                        }),
                        Some(parent) => events.extend(self.nested_text(parent, text)),
                    }
                }
                Some("thinking") if parent.is_none() => {
                    let ms = self
                        .thinking_since
                        .take()
                        .map(|t| t.elapsed().as_millis() as u64);
                    self.thoughts += 1;
                    let id = format!("thought-{}", self.thoughts);
                    events.push(TurnEvent::Step {
                        step: ToolStep {
                            // Nothing to wait for: a thought is over once it is shown.
                            output: Some(String::new()),
                            duration_ms: ms,
                            ..ToolStep::new(id, StepKind::Thought, "Thinking".into(), String::new())
                        }
                        .into(),
                    });
                }
                Some("tool_use") => events.extend(self.tool_use(block, parent)),
                _ => {}
            }
        }
        events
    }

    /// Something a sub-agent said, as a step under its row. The last one is also its report,
    /// unless it handed one over: what follows that is only a remark.
    fn nested_text(&mut self, parent: &str, text: &str) -> Option<TurnEvent> {
        if self.calls.get(parent)?.handed_back {
            return None;
        }
        self.report(parent, text, false);
        self.nested_texts += 1;
        let id = format!("text-{}", self.nested_texts);
        Some(TurnEvent::Step {
            step: ToolStep {
                // Clipped like the report, so the chat can tell the two are the same.
                text: Some(clip_at(text, REPORT_CLIP)),
                output: Some(String::new()),
                parent_id: Some(parent.to_string()),
                ..ToolStep::new(id, StepKind::Other, "Text".into(), String::new())
            }
            .into(),
        })
    }

    /// Keeps `text` as a sub-agent's report.
    fn report(&mut self, call_id: &str, text: &str, handed_back: bool) {
        if let Some(call) = self.calls.get_mut(call_id) {
            call.report = Some(text.to_string());
            call.handed_back = handed_back;
        }
    }

    fn tool_use(&mut self, block: &Value, parent: Option<&str>) -> Option<TurnEvent> {
        let id = block["id"].as_str().unwrap_or_default();
        let name = block["name"].as_str().unwrap_or_default();
        let input = &block["input"];
        if name == HANDBACK_TOOL {
            if let (Some(parent), Some(message)) = (parent, input["message"].as_str()) {
                self.report(parent, message, true);
            }
            return None;
        }
        if is_task_tool(name) {
            // A sub-agent's own checklist is its business.
            return match parent {
                None => self.tasks.call(id, name, input),
                Some(_) => None,
            }
            .map(|tasks| TurnEvent::Tasks { tasks });
        }
        if self.calls.contains_key(id) {
            return None;
        }
        let max = if parent.is_some() { NESTED_CLIP } else { CLIP };
        let mut step = tool_step(id.to_string(), name, input, max);
        step.parent_id = parent.map(str::to_string);
        self.calls.insert(
            id.to_string(),
            Call {
                started: Instant::now(),
                kind: step.kind,
                nested: parent.is_some(),
                report: None,
                handed_back: false,
            },
        );
        Some(TurnEvent::Step { step: step.into() })
    }

    /// The results the agent got back for its tool calls, with how long each call took.
    fn tool_results(&mut self, content: &Value, tool_use_result: &Value) -> Vec<TurnEvent> {
        let Some(blocks) = content.as_array() else {
            return Vec::new();
        };
        let results: Vec<&Value> = blocks
            .iter()
            .filter(|b| b["type"] == "tool_result")
            .collect();
        // The line's structured result describes one call; with several there is no telling which.
        let tool_use_result = match results.as_slice() {
            [_] => tool_use_result,
            _ => &Value::Null,
        };
        let mut events = Vec::new();
        for block in results {
            let Some(id) = block["tool_use_id"].as_str() else {
                continue;
            };
            let is_error = block["is_error"].as_bool().unwrap_or(false);
            if let Some(tasks) = self.tasks.result(id, is_error, tool_use_result) {
                events.push(TurnEvent::Tasks { tasks });
            }
            // Calls without a row (the checklist's, a report handed over) end here.
            let Some(call) = self.calls.get(id) else {
                continue;
            };
            // Sub-agents run in the background: this result only says it was launched, and
            // `task_notification` says when it is over.
            if tool_use_result["status"] == "async_launched" && !is_error {
                if let Some(task) = tool_use_result["agentId"].as_str() {
                    self.background.insert(task.to_string(), id.to_string());
                }
                continue;
            }
            let output = match call.kind {
                // Only a failed read shows what came back; keeping whole files costs memory.
                StepKind::Read if !is_error => String::new(),
                StepKind::Agent if !is_error => {
                    if let Some(progress) = progress_from(
                        &tool_use_result["totalTokens"],
                        &tool_use_result["totalToolUseCount"],
                    ) {
                        events.push(TurnEvent::StepProgress {
                            id: id.to_string(),
                            progress,
                        });
                    }
                    clip_at(&agent_report(call, tool_use_result, block), REPORT_CLIP)
                }
                _ if call.nested => clip_at(&result_text(&block["content"]), NESTED_CLIP),
                _ => clip_at(&result_text(&block["content"]), CLIP),
            };
            let duration_ms = Some(call.started.elapsed().as_millis() as u64);
            // That was its report: a notification that still follows only has a summary.
            if call.kind == StepKind::Agent && !is_error {
                self.report(id, &output, true);
            }
            events.push(TurnEvent::StepResult {
                id: id.to_string(),
                output,
                is_error,
                duration_ms,
            });
        }
        events
    }
}

/// What a sub-agent answered: the report it handed over, else its result. The block's own text
/// comes last because it is wrapped in harness notices.
fn agent_report(call: &Call, tool_use_result: &Value, block: &Value) -> String {
    if let (true, Some(report)) = (call.handed_back, &call.report) {
        return report.clone();
    }
    if tool_use_result["content"].is_array() {
        return result_text(&tool_use_result["content"]);
    }
    result_text(&block["content"])
}

fn progress_event(id: String, usage: &Value) -> Option<TurnEvent> {
    progress_from(&usage["total_tokens"], &usage["tool_uses"])
        .map(|progress| TurnEvent::StepProgress { id, progress })
}

fn progress_from(tokens: &Value, tool_uses: &Value) -> Option<StepProgress> {
    Some(StepProgress {
        tokens: tokens.as_u64()?,
        tool_uses: tool_uses.as_u64()?,
    })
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

/// A tool call as a row: what kind of step it is and what it acted on. Edited text is kept up
/// to `max` characters.
fn tool_step(id: String, name: &str, input: &Value, max: usize) -> ToolStep {
    let text = |key: &str| input[key].as_str().unwrap_or_default().to_string();
    let clip = |text: &str| clip_at(text, max);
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
        "Skill" => (StepKind::Other, text("skill"), None, None),
        _ => (StepKind::Other, input_target(input), None, None),
    };
    let prompt = (kind == StepKind::Agent).then(|| clip(&text("prompt")));
    let skill = (name == "Skill").then(|| text("skill"));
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
        old_text,
        new_text,
        detail: Some(detail).filter(|d| !d.is_empty()),
        prompt: prompt.filter(|p| !p.is_empty()),
        skill: skill.filter(|s| !s.is_empty()),
        ..ToolStep::new(id, kind, name.to_string(), target)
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
    use crate::models::{SubTask, SubTaskStatus};

    fn feed(parser: &mut StreamParser, line: &str) -> Vec<TurnEvent> {
        parser.feed(line)
    }

    /// The step results among `events`: id, output and whether it failed.
    fn results(events: &[TurnEvent]) -> Vec<(String, String, bool)> {
        events
            .iter()
            .filter_map(|e| match e {
                TurnEvent::StepResult {
                    id,
                    output,
                    is_error,
                    ..
                } => Some((id.clone(), output.clone(), *is_error)),
                _ => None,
            })
            .collect()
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
        for id in ["toolu_1", "toolu_2"] {
            let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"ID","name":"Bash","input":{"command":"ls"}}]}}"#;
            feed(&mut p, &call.replace("ID", id));
        }
        let plain = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_1","type":"tool_result","content":"ok"}]}}"#;
        assert_eq!(
            results(&feed(&mut p, plain)),
            [("toolu_1".to_string(), "ok".to_string(), false)]
        );
        let blocks = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_2","type":"tool_result","is_error":true,"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}]}}"#;
        assert_eq!(
            results(&feed(&mut p, blocks)),
            [("toolu_2".to_string(), "a\nb".to_string(), true)]
        );
    }

    #[test]
    fn result_event_is_taken_from_the_stream() {
        let mut p = StreamParser::default();
        feed(&mut p, "not json");
        assert_eq!(p.result(), None);
        feed(
            &mut p,
            r#"{"type":"system","subtype":"init","session_id":"abc"}"#,
        );
        feed(
            &mut p,
            r#"{"type":"result","is_error":false,"result":" Hi there ","session_id":"abc"}"#,
        );
        assert_eq!(p.result().map(|r| r.text.as_str()), Some("Hi there"));
        assert_eq!(p.session_id().as_deref(), Some("abc"));
    }

    /// A parser that already saw the agent launch the sub-agent `toolu_a` as task `task_1`.
    fn with_sub_agent() -> StreamParser {
        let mut p = StreamParser::default();
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_a","name":"Agent","input":{"description":"Map the store","subagent_type":"Explore","prompt":"List its slices"}}]}}"#;
        let events = feed(&mut p, call);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.kind, StepKind::Agent);
        assert_eq!(step.detail.as_deref(), Some("Explore"));
        assert_eq!(step.prompt.as_deref(), Some("List its slices"));
        let launched = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_a","type":"tool_result","content":"Launched"}]},"tool_use_result":{"status":"async_launched","agentId":"task_1"}}"#;
        // Launching it is not finishing it.
        assert!(feed(&mut p, launched).is_empty());
        p
    }

    #[test]
    fn a_background_sub_agent_ends_with_its_report() {
        let mut p = with_sub_agent();
        let read = r#"{"type":"assistant","parent_tool_use_id":"toolu_a","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","id":"toolu_b","name":"Read","input":{"file_path":"/a.ts"}}]}}"#;
        let events = feed(&mut p, read);
        let [TurnEvent::Step { step: said }, TurnEvent::Step { step }] = events.as_slice() else {
            panic!("its text is not the reply, got {events:?}");
        };
        assert_eq!(said.text.as_deref(), Some("Looking."));
        assert_eq!(said.parent_id.as_deref(), Some("toolu_a"));
        assert_eq!(step.parent_id.as_deref(), Some("toolu_a"));

        let progress = r#"{"type":"system","subtype":"task_progress","task_id":"task_1","usage":{"total_tokens":1200,"tool_uses":3,"duration_ms":10}}"#;
        assert_eq!(
            feed(&mut p, progress),
            [TurnEvent::StepProgress {
                id: "toolu_a".into(),
                progress: StepProgress {
                    tool_uses: 3,
                    tokens: 1200
                }
            }]
        );

        let answer = r#"{"type":"assistant","parent_tool_use_id":"toolu_a","message":{"content":[{"type":"text","text":"The store has three slices."}]}}"#;
        feed(&mut p, answer);
        let over = r#"{"type":"system","subtype":"task_notification","task_id":"task_1","status":"completed","summary":"Agent completed"}"#;
        assert_eq!(
            results(&feed(&mut p, over)),
            [(
                "toolu_a".to_string(),
                "The store has three slices.".to_string(),
                false
            )]
        );
    }

    #[test]
    fn a_report_handed_over_wins_and_shows_no_step() {
        let mut p = with_sub_agent();
        let handback = r#"{"type":"assistant","parent_tool_use_id":"toolu_a","message":{"content":[{"type":"tool_use","id":"toolu_h","name":"SubagentHandback","input":{"message":"Full report"}}]}}"#;
        assert!(feed(&mut p, handback).is_empty());
        let remark = r#"{"type":"assistant","parent_tool_use_id":"toolu_a","message":{"content":[{"type":"text","text":"Done."}]}}"#;
        assert!(feed(&mut p, remark).is_empty());
        let over = r#"{"type":"system","subtype":"task_notification","task_id":"task_1","tool_use_id":"toolu_a","status":"completed","summary":"Agent completed"}"#;
        assert_eq!(
            results(&feed(&mut p, over)),
            [("toolu_a".to_string(), "Full report".to_string(), false)]
        );
    }

    #[test]
    fn a_sub_agent_waited_for_keeps_its_result() {
        let mut p = StreamParser::default();
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_a","name":"Agent","input":{"description":"Map the store"}}]}}"#;
        feed(&mut p, call);
        let done = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_a","type":"tool_result","content":"Three slices."}]}}"#;
        let over = r#"{"type":"system","subtype":"task_notification","tool_use_id":"toolu_a","status":"completed","summary":"Agent completed"}"#;
        for line in [done, over] {
            assert_eq!(
                results(&feed(&mut p, line)),
                [("toolu_a".to_string(), "Three slices.".to_string(), false)]
            );
        }
    }

    #[test]
    fn a_failed_sub_agent_says_why() {
        let mut p = with_sub_agent();
        let over = r#"{"type":"system","subtype":"task_notification","task_id":"task_1","status":"failed","summary":"Out of tokens"}"#;
        assert_eq!(
            results(&feed(&mut p, over)),
            [("toolu_a".to_string(), "Out of tokens".to_string(), true)]
        );
    }

    #[test]
    fn a_stopped_sub_agent_is_not_completed() {
        let mut p = with_sub_agent();
        let over = r#"{"type":"system","subtype":"task_notification","task_id":"task_1","status":"stopped","summary":"Agent stopped"}"#;
        assert_eq!(
            results(&feed(&mut p, over)),
            [("toolu_a".to_string(), "Agent stopped".to_string(), true)]
        );
    }

    #[test]
    fn the_checklist_follows_task_calls_and_shows_no_step() {
        let mut p = StreamParser::default();
        let create = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"TaskCreate","input":{"subject":"Write the parser"}}]}}"#;
        assert!(feed(&mut p, create).is_empty());
        let created = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_1","type":"tool_result","content":"ok"}]},"tool_use_result":{"task":{"id":"7","subject":"Write the parser"}}}"#;
        let task = |status| SubTask {
            id: "7".into(),
            title: "Write the parser".into(),
            status,
            active: None,
        };
        assert_eq!(
            feed(&mut p, created),
            [TurnEvent::Tasks {
                tasks: vec![task(SubTaskStatus::Pending)]
            }]
        );
        let update = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_2","name":"TaskUpdate","input":{"taskId":"7","status":"in_progress"}}]}}"#;
        assert_eq!(
            feed(&mut p, update),
            [TurnEvent::Tasks {
                tasks: vec![task(SubTaskStatus::InProgress)]
            }]
        );
        // A sub-agent keeps its own list.
        let nested = update.replace("toolu_2", "toolu_3").replace(
            r#""message""#,
            r#""parent_tool_use_id":"toolu_x","message""#,
        );
        assert!(feed(&mut p, &nested).is_empty());
    }

    #[test]
    fn a_skill_call_is_a_step_that_names_the_skill() {
        let mut p = StreamParser::default();
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_s","name":"Skill","input":{"skill":"ship","args":"now"}}]}}"#;
        let events = feed(&mut p, call);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.kind, StepKind::Other);
        assert_eq!(step.name, "Skill");
        assert_eq!(step.target, "ship");
        assert_eq!(step.skill.as_deref(), Some("ship"));
        assert_eq!(step.output, None);
        let launched = r#"{"type":"user","message":{"content":[{"tool_use_id":"toolu_s","type":"tool_result","content":"Launching skill: ship"}]},"tool_use_result":{"success":true,"commandName":"ship"}}"#;
        assert_eq!(
            results(&feed(&mut p, launched)),
            [("toolu_s".to_string(), "Launching skill: ship".to_string(), false)]
        );
        // The skill's own text comes back as a message of the harness, not as anything to show.
        let text = r##"{"type":"user","isSynthetic":true,"message":{"content":[{"type":"text","text":"# Ship"}]}}"##;
        assert!(feed(&mut p, text).is_empty());
    }

    #[test]
    fn a_sub_agents_skill_call_and_a_failed_one_are_told_apart() {
        let mut p = with_sub_agent();
        let call = r#"{"type":"assistant","parent_tool_use_id":"toolu_a","message":{"content":[{"type":"tool_use","id":"toolu_s","name":"Skill","input":{"skill":"nope"}}]}}"#;
        let events = feed(&mut p, call);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        assert_eq!(step.skill.as_deref(), Some("nope"));
        assert_eq!(step.parent_id.as_deref(), Some("toolu_a"));
        let failed = r#"{"type":"user","parent_tool_use_id":"toolu_a","message":{"content":[{"tool_use_id":"toolu_s","type":"tool_result","is_error":true,"content":"Unknown skill: nope"}]}}"#;
        assert_eq!(
            results(&feed(&mut p, failed)),
            [("toolu_s".to_string(), "Unknown skill: nope".to_string(), true)]
        );
    }

    #[test]
    fn only_skill_calls_carry_a_skill_and_older_steps_still_read() {
        let read = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t","name":"Read","input":{"file_path":"/a"}}]}}"#;
        let events = StreamParser::default().feed(read);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step, got {events:?}");
        };
        let saved = serde_json::to_string(step).expect("json");
        assert!(!saved.contains("skill"), "{saved}");
        let old: ToolStep = serde_json::from_str(&saved).expect("a step saved before skills");
        assert_eq!(old.skill, None);
    }

    #[test]
    fn long_output_is_clipped() {
        let long = "x".repeat(CLIP + 10);
        let clipped = clip_at(&long, CLIP);
        assert_eq!(clipped.chars().count(), CLIP + 1);
        assert!(clipped.ends_with('…'));
        assert_eq!(clip_at("short", CLIP), "short");
    }
}
