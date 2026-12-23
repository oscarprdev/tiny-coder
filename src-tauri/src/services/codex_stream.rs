//! Reads the `codex exec --json` lines as turn progress: what the agent says, the steps it takes
//! with what they returned, and its checklist. Each message comes whole, not as it is written.
//! Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::mem;
use std::path::Path;
use std::time::Instant;

use serde_json::Value;

use crate::models::{StepKind, SubTask, SubTaskStatus, ToolStep, TurnEvent};
use crate::services::step_text::{clip_at, input_target, result_text, CLIP};

/// Turns the lines of a run into events, and keeps what the run ends with.
pub struct StreamParser<'a> {
    /// The thread's folder: the files in it are named from there.
    cwd: &'a Path,
    /// When the last line came. A thought is only told once it is over, and it started then.
    last_line: Instant,
    /// When each call still running started.
    running: HashMap<String, Instant>,
    /// The conversation. Known before the agent does anything, so a turn that is stopped or fails
    /// can still be continued.
    pub session_id: Option<String>,
    /// The last thing the agent said.
    pub answer: String,
    /// Why the turn failed.
    pub failure: Option<String>,
    /// The tokens of the whole conversation, earlier turns included. Only a turn that finishes says.
    pub tokens: Option<u64>,
}

impl<'a> StreamParser<'a> {
    pub fn new(cwd: &'a Path) -> Self {
        Self {
            cwd,
            last_line: Instant::now(),
            running: HashMap::new(),
            session_id: None,
            answer: String::new(),
            failure: None,
            tokens: None,
        }
    }

    /// The events one line carries, in order. Lines and items it doesn't know are ignored, and so
    /// are warnings, which come as items of type `error`.
    pub fn feed(&mut self, line: &str) -> Vec<TurnEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let last_line = mem::replace(&mut self.last_line, Instant::now());
        match v["type"].as_str() {
            Some("thread.started") => self.session_id = v["thread_id"].as_str().map(String::from),
            Some("turn.completed") => {
                // The cached input is part of the input, and the reasoning part of the output.
                let count = |key: &str| v["usage"][key].as_u64();
                self.tokens = count("input_tokens")
                    .zip(count("output_tokens"))
                    .map(|(i, o)| i + o);
            }
            Some("turn.failed") => self.failure = Some(words(&v["error"]["message"])),
            // It tries again after one of these. Those that end the turn come in `turn.failed` too.
            Some("error") => {
                let why = words(&v["message"]);
                // "Reconnecting... 1/5 (what went wrong)"
                let text = why.split(" (").next().unwrap_or_default().to_string();
                return vec![TurnEvent::Notice { text }];
            }
            Some("item.completed") => return self.item(&v["item"], true, last_line),
            Some("item.started" | "item.updated") => {
                return self.item(&v["item"], false, last_line)
            }
            _ => {}
        }
        Vec::new()
    }

    /// `done` is whether the item is over: it has what the call returned then.
    fn item(&mut self, item: &Value, done: bool, last_line: Instant) -> Vec<TurnEvent> {
        let text = |key: &str| item[key].as_str().unwrap_or_default();
        let step = |kind, name: &str, target: String, output: &str| ToolStep {
            output: done.then(|| clip_at(output, CLIP)),
            // A web search has no status.
            is_error: !matches!(text("status"), "completed" | "in_progress" | ""),
            ..ToolStep::new(text("id").into(), kind, name.into(), target)
        };
        let call = match text("type") {
            "agent_message" if done => {
                self.answer = text("text").trim().to_string();
                let text = self.answer.clone();
                // The first one is what shows that the model answers.
                return vec![TurnEvent::Reset, TurnEvent::Text { text }];
            }
            "reasoning" if done => ToolStep {
                duration_ms: Some(last_line.elapsed().as_millis() as u64),
                ..step(StepKind::Thought, "Thinking", String::new(), "")
            },
            "command_execution" => step(
                StepKind::Run,
                "exec_command",
                script(text("command")),
                text("aggregated_output"),
            ),
            "mcp_tool_call" => step(
                StepKind::Other,
                &format!("mcp__{}__{}", text("server"), text("tool")),
                input_target(&item["arguments"]),
                &match item["error"]["message"].as_str() {
                    Some(why) => why.to_string(),
                    None => result_text(&item["result"]["content"]),
                },
            ),
            // The agents it starts work out of sight: only these calls are told.
            "collab_tool_call" => {
                let agents = item["agents_states"].as_object();
                let said = agents.into_iter().flatten();
                let said = said.filter_map(|(_, agent)| agent["message"].as_str());
                let said = said.collect::<Vec<_>>().join("\n\n");
                step(StepKind::Other, text("tool"), input_target(item), &said)
            }
            // What it looks for is only known once it is over.
            "web_search" if done => {
                let page = matches!(
                    item["action"]["type"].as_str(),
                    Some("open_page" | "find_in_page")
                );
                let name = if page { "WebFetch" } else { "WebSearch" };
                step(StepKind::Web, name, text("query").into(), "")
            }
            "file_change" if done => {
                let changes = item["changes"].as_array().into_iter().flatten();
                return changes
                    .enumerate()
                    .map(|(n, change)| {
                        let (kind, name) = match change["kind"].as_str() {
                            Some("add") => (StepKind::Write, "apply_patch"),
                            Some("delete") => (StepKind::Other, "Delete"),
                            _ => (StepKind::Edit, "apply_patch"),
                        };
                        let path = Path::new(change["path"].as_str().unwrap_or_default());
                        let path = path.strip_prefix(self.cwd).unwrap_or(path);
                        let mut step = step(kind, name, path.display().to_string(), "");
                        step.id = format!("{}:{n}", step.id);
                        TurnEvent::Step { step: step.into() }
                    })
                    .collect();
            }
            "todo_list" => {
                let tasks = checklist(&item["items"]);
                return vec![TurnEvent::Tasks { tasks }];
            }
            _ => return Vec::new(),
        };
        self.call(call).into_iter().collect()
    }

    /// A call as a row, and once it is over, what it returned. One only told then comes whole.
    fn call(&mut self, step: ToolStep) -> Option<TurnEvent> {
        let Some(output) = &step.output else {
            let new = self
                .running
                .insert(step.id.clone(), Instant::now())
                .is_none();
            return new.then(|| TurnEvent::Step { step: step.into() });
        };
        Some(match self.running.remove(&step.id) {
            Some(started) => TurnEvent::StepResult {
                output: output.clone(),
                id: step.id,
                is_error: step.is_error,
                duration_ms: Some(started.elapsed().as_millis() as u64),
            },
            None => TurnEvent::Step { step: step.into() },
        })
    }
}

/// An error's words. One the API answered with comes as the JSON it sent.
fn words(message: &Value) -> String {
    let message = message.as_str().unwrap_or_default();
    let body: Value = serde_json::from_str(message).unwrap_or_default();
    let inside = body["error"]["message"]
        .as_str()
        .or(body["detail"].as_str());
    inside.unwrap_or(message).to_string()
}

/// What a command runs, without the shell around it: `/bin/zsh -lc 'cat a.txt'`.
fn script(command: &str) -> String {
    match shell_words::split(command).as_deref() {
        Ok([shell, flag, script])
            if shell.ends_with("sh") && matches!(flag.as_str(), "-lc" | "-c") =>
        {
            script.clone()
        }
        _ => command.to_string(),
    }
}

/// The to-do list only says what is done: the first task that isn't is the one it is on.
fn checklist(items: &Value) -> Vec<SubTask> {
    let mut on_it = true;
    let items = items.as_array().into_iter().flatten();
    items
        .enumerate()
        .map(|(n, item)| SubTask {
            id: n.to_string(),
            title: item["text"].as_str().unwrap_or_default().to_string(),
            status: if item["completed"] == true {
                SubTaskStatus::Completed
            } else if mem::take(&mut on_it) {
                SubTaskStatus::InProgress
            } else {
                SubTaskStatus::Pending
            },
            active: None,
        })
        .collect()
}
