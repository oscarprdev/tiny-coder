//! Counts the tokens of a `claude` turn from its stream, one API response at a time.
//!
//! The run's own totals are not used: they include what the session spent before it was
//! resumed, start over after some interrupted turns, and never come when a turn is stopped.
//! Plain Rust, no Tauri types.

use std::collections::HashMap;

use serde_json::Value;

use crate::models::{ModelUsage, Provider};

/// The counts of a response's `usage`. Together they are every token it read or wrote.
const COUNTS: [&str; 4] = [
    "input_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "output_tokens",
];

struct Response {
    model: String,
    counts: [u64; COUNTS.len()],
}

impl Response {
    /// Several lines describe one response and their counts only grow, so the highest is right.
    fn raise(&mut self, usage: &Value) {
        for (count, key) in self.counts.iter_mut().zip(COUNTS) {
            *count = (*count).max(usage[key].as_u64().unwrap_or(0));
        }
    }
}

#[derive(Default)]
pub struct UsageCounter {
    /// Every response seen, by its message id.
    responses: HashMap<String, Response>,
    /// The response being written, by the sub-agent call it belongs to (`None`: the agent).
    writing: HashMap<Option<String>, String>,
}

impl UsageCounter {
    /// Reads one stream line. The output count is only final in `message_delta`; without
    /// partial messages, as for sub-agents, it stays at what the response started with.
    pub fn feed(&mut self, line: &Value) {
        match line["type"].as_str() {
            Some("assistant") => self.response(&line["message"]),
            Some("stream_event") => {
                let event = &line["event"];
                let parent = || line["parent_tool_use_id"].as_str().map(String::from);
                match event["type"].as_str() {
                    Some("message_start") => {
                        let message = &event["message"];
                        if let Some(id) = message["id"].as_str() {
                            self.writing.insert(parent(), id.to_string());
                        }
                        self.response(message);
                    }
                    Some("message_delta") => {
                        let id = self.writing.get(&parent());
                        if let Some(response) = id.and_then(|id| self.responses.get_mut(id)) {
                            response.raise(&event["usage"]);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn response(&mut self, message: &Value) {
        let (Some(id), Some(model)) = (message["id"].as_str(), message["model"].as_str()) else {
            return;
        };
        self.responses
            .entry(id.to_string())
            .or_insert_with(|| Response {
                model: model.to_string(),
                counts: [0; COUNTS.len()],
            })
            .raise(&message["usage"]);
    }

    /// The tokens so far, per model.
    pub fn totals(&self) -> Vec<ModelUsage> {
        let mut totals: HashMap<&str, u64> = HashMap::new();
        for response in self.responses.values() {
            *totals.entry(&response.model).or_default() += response.counts.iter().sum::<u64>();
        }
        totals
            .into_iter()
            .map(|(model, tokens)| ModelUsage {
                model: model.to_string(),
                provider: Provider::Claude,
                tokens,
            })
            .collect()
    }
}
