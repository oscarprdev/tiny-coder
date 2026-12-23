//! Reads the `cursor-agent -p --output-format stream-json --stream-partial-output` lines as turn
//! progress: the text as it is written, the steps with what they returned, and its checklist. No
//! signed-in turn was ever seen, so whatever it doesn't know is left alone. Plain Rust, no Tauri
//! types.

use std::collections::HashMap;
use std::mem;
use std::path::Path;
use std::time::Instant;

use serde_json::Value;

use crate::models::{StepKind, SubTask, SubTaskStatus, ToolStep, TurnEvent};
use crate::services::step_text::{clip_at, input_target, result_text, CLIP};

/// What a call it wouldn't run says: it gives no reason of its own.
const REFUSED: &str = "Cursor refused this: not allowed at this permission level.";

/// Turns the lines of a run into events, and keeps what the run ends with.
pub struct StreamParser<'a> {
    /// The thread's folder: the files in it are named from there.
    cwd: &'a Path,
    /// When the thought being had started.
    thinking: Option<Instant>,
    thoughts: usize,
    /// When each call still running started.
    running: HashMap<String, Instant>,
    tasks: Vec<SubTask>,
    /// The text of the message being written.
    segment: String,
    /// Where its last delta starts.
    last_delta: usize,
    /// The last message that was complete.
    said: String,
    /// The conversation. Known before the agent does anything, so a turn that is stopped or fails
    /// can still be continued.
    pub session_id: Option<String>,
    /// Set once the turn is over. A turn that failed never says.
    pub answer: Option<String>,
    /// The tokens of the turn, cached ones included.
    pub tokens: u64,
}

impl<'a> StreamParser<'a> {
    pub fn new(cwd: &'a Path) -> Self {
        Self {
            cwd,
            thinking: None,
            thoughts: 0,
            running: HashMap::new(),
            tasks: Vec::new(),
            segment: String::new(),
            last_delta: 0,
            said: String::new(),
            session_id: None,
            answer: None,
            tokens: 0,
        }
    }

    /// The events one line carries, in order.
    pub fn feed(&mut self, line: &str) -> Vec<TurnEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let subtype = v["subtype"].as_str().unwrap_or_default();
        match v["type"].as_str() {
            Some("system") if subtype == "init" => {
                self.session_id = v["session_id"].as_str().map(String::from);
            }
            Some("assistant") => return self.delta(&v).into_iter().collect(),
            Some("thinking") if subtype == "delta" => {
                self.thinking.get_or_insert_with(Instant::now);
            }
            Some("thinking") if subtype == "completed" => return vec![self.thought()],
            Some("tool_call") => return self.tool_call(&v, subtype == "completed"),
            Some("retry") => {
                let mut events = self.drop_copy();
                events.push(notice("Retrying…"));
                return events;
            }
            Some("interaction_query") => return self.drop_copy(),
            Some("connection") if subtype == "reconnecting" => {
                return vec![notice("Reconnecting…")];
            }
            Some("result") => self.finish(&v),
            _ => {}
        }
        Vec::new()
    }

    /// More of the message. The CLI also sends whole copies of one: before a tool call with the
    /// time and the call's id, and at the end with neither.
    fn delta(&mut self, v: &Value) -> Option<TurnEvent> {
        if v["timestamp_ms"].is_null() || !v["model_call_id"].is_null() {
            return None;
        }
        let text = result_text(&v["message"]["content"]);
        if text.is_empty() {
            return None;
        }
        self.last_delta = self.segment.len();
        self.segment.push_str(&text);
        Some(TurnEvent::Delta { text })
    }

    /// The copy it sends before a retry or a question looks like a delta: it shows as the last
    /// one repeating all that came before it.
    fn drop_copy(&mut self) -> Vec<TurnEvent> {
        let (before, last) = self.segment.split_at(self.last_delta);
        if before.is_empty() || before != last {
            return Vec::new();
        }
        self.segment.truncate(self.last_delta);
        self.last_delta = 0;
        let text = self.segment.clone();
        vec![TurnEvent::Reset, TurnEvent::Delta { text }]
    }

    fn thought(&mut self) -> TurnEvent {
        self.thoughts += 1;
        let id = format!("thought-{}", self.thoughts);
        let mut step = ToolStep::new(id, StepKind::Thought, "Thinking".into(), String::new());
        step.output = Some(String::new());
        step.duration_ms = self.thinking.take().map(elapsed);
        TurnEvent::Step { step: step.into() }
    }

    fn tool_call(&mut self, v: &Value, done: bool) -> Vec<TurnEvent> {
        let mut events = Vec::new();
        let text = mem::take(&mut self.segment);
        self.last_delta = 0;
        if !text.trim().is_empty() {
            self.said.clone_from(&text);
            events.push(TurnEvent::Text { text });
        }
        // One member says which tool it is: `readToolCall`, `shellToolCall`…
        let call = v["tool_call"].as_object().into_iter().flatten();
        let mut call = call.filter_map(|(key, call)| Some((key.strip_suffix("ToolCall")?, call)));
        let Some((tool, call)) = call.next() else {
            return events;
        };
        let id = v["call_id"].as_str();
        let id = id.or(v["tool_call"]["toolCallId"].as_str());
        let id = id.unwrap_or_default().to_string();
        let (args, result) = (&call["args"], &call["result"]);
        match tool {
            "updateTodos" => events.extend(self.checklist(args, result)),
            // Reading the list back says nothing new.
            "readTodos" => {}
            _ => events.extend(self.step(id, tool, args, done.then_some(result))),
        }
        events
    }

    /// A call as a row, and once it is over, what it returned.
    fn step(
        &mut self,
        id: String,
        tool: &str,
        args: &Value,
        result: Option<&Value>,
    ) -> Option<TurnEvent> {
        // What an edit changes is only known once it is over.
        if tool == "edit" && result.is_none() {
            self.running.insert(id, Instant::now());
            return None;
        }
        let mut step = self.describe(id, tool, args);
        let Some(result) = result else {
            self.running.insert(step.id.clone(), Instant::now());
            return Some(TurnEvent::Step { step: step.into() });
        };
        let (case, value) = result
            .as_object()
            .into_iter()
            .flatten()
            .find(|(_, value)| value.is_object())
            .map_or(("", &Value::Null), |(case, value)| (case.as_str(), value));
        let (output, is_error) = outcome(tool, case, value);
        step.output = Some(clip_at(&output, CLIP));
        step.is_error = is_error;
        step.duration_ms = self.running.remove(&step.id).map(elapsed);
        if tool == "edit" && case == "success" {
            edited(&mut step, value);
        }
        // An edit's row, and that of a call only told once over, comes whole.
        Some(match step.duration_ms {
            Some(duration_ms) if tool != "edit" => TurnEvent::StepResult {
                id: step.id,
                output: step.output.unwrap_or_default(),
                is_error,
                duration_ms: Some(duration_ms),
            },
            _ => TurnEvent::Step { step: step.into() },
        })
    }

    fn describe(&self, id: String, tool: &str, args: &Value) -> ToolStep {
        let arg = |key: &str| args[key].as_str().unwrap_or_default().to_string();
        let path = |key: &str| {
            let path = Path::new(args[key].as_str().unwrap_or_default());
            let path = path.strip_prefix(self.cwd).unwrap_or(path);
            path.display().to_string()
        };
        let optional = |text: String| (!text.is_empty()).then_some(text);
        let (kind, name, target) = match tool {
            "read" => (StepKind::Read, "Read", path("path")),
            "edit" => (StepKind::Edit, "Edit", path("path")),
            "delete" => (StepKind::Other, "Delete", path("path")),
            "ls" => (StepKind::Other, "List", path("path")),
            "shell" => (StepKind::Run, "Shell", arg("command")),
            "grep" => (StepKind::Search, "Grep", arg("pattern")),
            "glob" => (StepKind::Search, "Glob", arg("globPattern")),
            "semSearch" => (StepKind::Search, "Search", arg("query")),
            "webSearch" => (StepKind::Web, "WebSearch", arg("searchTerm")),
            "webFetch" | "fetch" => (StepKind::Web, "WebFetch", arg("url")),
            "task" => (StepKind::Agent, "Task", arg("description")),
            "mcp" => {
                let target = input_target(&args["args"]);
                let name = format!("mcp__{}__{}", arg("providerIdentifier"), arg("toolName"));
                return ToolStep::new(id, StepKind::Other, name, target);
            }
            // Its own name, which the chat splits into words.
            _ => (StepKind::Other, tool, input_target(args)),
        };
        let mut step = ToolStep::new(id, kind, name.into(), target);
        match tool {
            "shell" => step.detail = optional(arg("description")),
            "grep" => step.detail = optional(path("path")),
            "glob" => step.detail = optional(path("targetDirectory")),
            "task" => {
                step.prompt = optional(arg("prompt"));
                // Its kind is the one member of an object.
                let kinds = args["subagentType"].as_object();
                step.detail = kinds.and_then(|kinds| kinds.keys().next().cloned());
            }
            _ => {}
        }
        step
    }

    /// The whole list after a change to it. The call has what changes, and its result all of it.
    fn checklist(&mut self, args: &Value, result: &Value) -> Option<TurnEvent> {
        let before = self.tasks.clone();
        match result["success"]["todos"].as_array() {
            Some(all) => self.tasks = all.iter().filter_map(task).collect(),
            // Refused or failed: nothing changed.
            None if !result.is_null() => return None,
            None => {
                if args["merge"] != true {
                    self.tasks.clear();
                }
                let changes = args["todos"].as_array().into_iter().flatten();
                for change in changes.filter_map(task) {
                    match self.tasks.iter_mut().find(|t| t.id == change.id) {
                        Some(known) => *known = change,
                        None => self.tasks.push(change),
                    }
                }
            }
        }
        (self.tasks != before).then(|| TurnEvent::Tasks {
            tasks: self.tasks.clone(),
        })
    }

    fn finish(&mut self, v: &Value) {
        // Its input leaves out the cached tokens. Big numbers come as text.
        const COUNTS: [&str; 4] = [
            "inputTokens",
            "outputTokens",
            "cacheReadTokens",
            "cacheWriteTokens",
        ];
        let count = |value: &Value| {
            let text = || value.as_str().and_then(|s| s.parse().ok());
            value.as_u64().or_else(text).unwrap_or(0)
        };
        self.tokens = COUNTS.iter().map(|key| count(&v["usage"][*key])).sum();
        // `result` glues all the text of the turn: the answer is the last message.
        let last = [&self.segment, &self.said];
        let last = last.iter().map(|text| text.trim()).find(|t| !t.is_empty());
        let glued = v["result"].as_str().unwrap_or_default().trim();
        self.answer = Some(last.unwrap_or(glued).to_string());
        if let Some(id) = v["session_id"].as_str() {
            self.session_id.get_or_insert_with(|| id.to_string());
        }
    }
}

fn notice(text: &str) -> TurnEvent {
    TurnEvent::Notice { text: text.into() }
}

fn elapsed(since: Instant) -> u64 {
    since.elapsed().as_millis() as u64
}

/// What a call returned, and whether it failed. `case` is which way it went.
fn outcome(tool: &str, case: &str, value: &Value) -> (String, bool) {
    let text = |key: &str| value[key].as_str().unwrap_or_default();
    match case {
        // A tool of another server can answer and say that it failed.
        "success" => (success(tool, value), value["isError"] == true),
        "failure" if tool == "shell" => {
            let output = success(tool, value);
            let code = value["exitCode"].as_i64().unwrap_or_default();
            (format!("Exit code {code}\n{output}"), true)
        }
        "permissionDenied" | "writePermissionDenied" | "readPermissionDenied" => {
            (REFUSED.into(), true)
        }
        "rejected" => match text("reason") {
            "" => (REFUSED.into(), true),
            why => (why.into(), true),
        },
        "timeout" => ("It timed out.".into(), true),
        "fileNotFound" => ("File not found".into(), true),
        // A result it doesn't know the shape of is not taken for a failure.
        "" => (String::new(), false),
        _ => {
            let why = ["error", "errorMessage", "modelVisibleError"];
            let why = why.iter().map(|key| text(key)).find(|why| !why.is_empty());
            (why.unwrap_or(case).into(), true)
        }
    }
}

/// What the chat keeps of a result that went well.
fn success(tool: &str, value: &Value) -> String {
    let text = |key: &str| value[key].as_str().unwrap_or_default().to_string();
    let list = |key: &str| value[key].as_array().into_iter().flatten();
    let lines = |key: &str| {
        let lines: Vec<&str> = list(key).filter_map(Value::as_str).collect();
        lines.join("\n")
    };
    match tool {
        "read" => text("content"),
        "edit" => text("message"),
        "shell" => match text("interleavedOutput") {
            output if output.is_empty() => text("stdout") + &text("stderr"),
            output => output,
        },
        "glob" => lines("files"),
        "grep" => grep(value),
        "webSearch" => {
            let found = list("references").map(|r| {
                let part = |key: &str| r[key].as_str().unwrap_or_default();
                format!("{}\n{}", part("title"), part("url"))
            });
            found.collect::<Vec<_>>().join("\n\n")
        }
        "webFetch" | "fetch" => match text("markdown") {
            page if page.is_empty() => text("content"),
            page => page,
        },
        "mcp" => {
            let parts = list("content").filter_map(|part| part["text"]["text"].as_str());
            parts.collect::<Vec<_>>().join("\n")
        }
        // A sub-agent's report is the last thing it said.
        "task" => {
            let steps = list("conversationSteps");
            let mut said = steps.filter_map(|step| step["assistantMessage"]["text"].as_str());
            said.next_back().unwrap_or_default().to_string()
        }
        _ => String::new(),
    }
}

/// The matches of a search, over the folders it looked in.
fn grep(value: &Value) -> String {
    let mut lines = Vec::new();
    let workspaces = value["workspaceResults"].as_object().into_iter().flatten();
    for (_, found) in workspaces {
        let files = found["content"]["matches"].as_array().into_iter().flatten();
        for file in files {
            let path = file["file"].as_str().unwrap_or_default();
            for hit in file["matches"].as_array().into_iter().flatten() {
                let at = hit["lineNumber"].as_u64().unwrap_or_default();
                let line = hit["content"].as_str().unwrap_or_default();
                lines.push(format!("{path}:{at}: {line}"));
            }
        }
        let names = found["files"]["files"].as_array().into_iter().flatten();
        lines.extend(names.filter_map(Value::as_str).map(String::from));
    }
    lines.join("\n")
}

/// Gives an edit's step what it removed and added, or what it wrote into a new file.
fn edited(step: &mut ToolStep, value: &Value) {
    // Lines of the diff are a sign, a space and the line; hunks have `...` between them.
    let diff = value["diffString"].as_str().unwrap_or_default();
    let side = |sign: char| {
        let lines = diff.lines().filter_map(|line| line.strip_prefix(sign));
        let lines: Vec<&str> = lines.map(|l| l.strip_prefix(' ').unwrap_or(l)).collect();
        (!lines.is_empty()).then(|| clip_at(&lines.join("\n"), CLIP))
    };
    let (removed, added) = (side('-'), side('+'));
    let before = value["beforeFullFileContent"].as_str().unwrap_or_default();
    let after = value["afterFullFileContent"].as_str().unwrap_or_default();
    if before.is_empty() && removed.is_none() && !after.is_empty() {
        step.kind = StepKind::Write;
        step.name = "Write".into();
        step.new_text = Some(clip_at(after, CLIP));
    } else {
        (step.old_text, step.new_text) = (removed, added);
    }
}

/// One entry of its to-do list. `None` for one with no text.
fn task(todo: &Value) -> Option<SubTask> {
    let status = todo["status"].as_str().unwrap_or_default();
    Some(SubTask {
        id: todo["id"].as_str().unwrap_or_default().into(),
        title: todo["content"].as_str()?.into(),
        status: match status.trim_start_matches("TODO_STATUS_") {
            "IN_PROGRESS" | "in_progress" => SubTaskStatus::InProgress,
            // A cancelled one is over too.
            "COMPLETED" | "completed" | "CANCELLED" | "cancelled" => SubTaskStatus::Completed,
            _ => SubTaskStatus::Pending,
        },
        active: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn said(text: &str, timed: bool, call: bool) -> Value {
        let mut line =
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}});
        if timed {
            line["timestamp_ms"] = 1.into();
        }
        if call {
            line["model_call_id"] = "m".into();
        }
        line
    }

    fn feed(parser: &mut StreamParser, lines: &[Value]) -> Vec<TurnEvent> {
        lines
            .iter()
            .flat_map(|line| parser.feed(&line.to_string()))
            .collect()
    }

    #[test]
    fn copies_of_a_message_are_not_written_twice() {
        let mut parser = StreamParser::new(Path::new("/p"));
        let read = json!({"type": "tool_call", "subtype": "started", "call_id": "c",
            "tool_call": {"readToolCall": {"args": {"path": "/p/a.txt"}}}});
        let events = feed(
            &mut parser,
            &[
                said("Loo", true, false),
                said("king", true, false),
                said("Looking", true, true),
                read,
                said("Done", true, false),
                said("Done", true, false),
                json!({"type": "retry", "subtype": "starting"}),
                said("Done", false, false),
                json!({"type": "result", "subtype": "success", "result": "LookingDone",
                    "usage": {"inputTokens": 1, "outputTokens": "2", "cacheReadTokens": 3, "cacheWriteTokens": 4}}),
            ],
        );
        assert_eq!(parser.answer.as_deref(), Some("Done"));
        assert_eq!(parser.tokens, 10);
        assert!(events.contains(&TurnEvent::Text {
            text: "Looking".into()
        }));
        assert!(events.contains(&TurnEvent::Reset));
        assert!(events.iter().any(|e| matches!(
            e,
            TurnEvent::Step { step } if step.target == "a.txt" && step.kind == StepKind::Read
        )));
    }

    #[test]
    fn an_edit_comes_whole_and_a_refusal_has_words() {
        let mut parser = StreamParser::new(Path::new("/p"));
        let call = |subtype: &str, result: Value| {
            json!({"type": "tool_call", "subtype": subtype, "call_id": "c",
                "tool_call": {"editToolCall": {"args": {"path": "/p/a.txt"}, "result": result}}})
        };
        let done = json!({"success": {"diffString": "  same\n- old\n+ new",
            "beforeFullFileContent": "same\nold", "afterFullFileContent": "same\nnew"}});
        assert!(feed(&mut parser, &[call("started", Value::Null)]).is_empty());
        let events = feed(&mut parser, &[call("completed", done)]);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step");
        };
        assert_eq!(
            (step.old_text.as_deref(), step.new_text.as_deref()),
            (Some("old"), Some("new"))
        );

        let refused = json!({"writePermissionDenied": {"path": "/p/a.txt", "error": "no"}});
        let events = feed(&mut parser, &[call("completed", refused)]);
        let [TurnEvent::Step { step }] = events.as_slice() else {
            panic!("one step");
        };
        assert_eq!(
            (step.output.as_deref(), step.is_error),
            (Some(REFUSED), true)
        );
    }
}
