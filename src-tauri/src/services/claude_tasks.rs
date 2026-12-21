//! The checklist the agent keeps while it works: `TaskCreate` and `TaskUpdate` calls (or the
//! older `TodoWrite`) as one list of subtasks. Plain Rust, no Tauri types.

use std::collections::HashMap;

use serde_json::Value;

use crate::models::{SubTask, SubTaskStatus};

/// Tools that only keep the list; the chat shows the list, never the calls.
const TOOLS: [&str; 5] = [
    "TaskCreate",
    "TaskUpdate",
    "TaskList",
    "TaskGet",
    "TodoWrite",
];

pub fn is_task_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

#[derive(Default)]
pub struct TaskList {
    tasks: Vec<SubTask>,
    /// Tasks being created, by call: their id only comes with the result.
    creating: HashMap<String, SubTask>,
}

impl TaskList {
    /// Reads a call of one of `TOOLS`. Returns the list when it changed.
    pub fn call(&mut self, call_id: &str, name: &str, input: &Value) -> Option<Vec<SubTask>> {
        match name {
            "TaskCreate" => {
                let task = SubTask {
                    id: String::new(),
                    title: text(input, &["subject", "description"])?,
                    status: SubTaskStatus::Pending,
                };
                self.creating.insert(call_id.to_string(), task);
                None
            }
            "TaskUpdate" => self.update(input),
            "TodoWrite" => {
                let todos = input["todos"].as_array()?;
                self.tasks = todos
                    .iter()
                    .enumerate()
                    .filter_map(|(i, todo)| {
                        Some(SubTask {
                            id: i.to_string(),
                            title: text(todo, &["content"])?,
                            status: status(&todo["status"]).unwrap_or(SubTaskStatus::Pending),
                        })
                    })
                    .collect();
                Some(self.tasks.clone())
            }
            _ => None,
        }
    }

    /// Reads the result of a call: a created task gets its id and joins the list.
    pub fn result(
        &mut self,
        call_id: &str,
        is_error: bool,
        result: &Value,
    ) -> Option<Vec<SubTask>> {
        let mut task = self.creating.remove(call_id)?;
        if is_error {
            return None;
        }
        // Tasks are numbered from 1 in the order they are created.
        task.id = id(&result["task"]["id"]).unwrap_or_else(|| (self.tasks.len() + 1).to_string());
        self.tasks.push(task);
        Some(self.tasks.clone())
    }

    fn update(&mut self, input: &Value) -> Option<Vec<SubTask>> {
        let id = ["taskId", "task_id", "id"]
            .iter()
            .find_map(|key| id(&input[key]))?;
        if input["status"] == "deleted" {
            self.tasks.retain(|t| t.id != id);
            return Some(self.tasks.clone());
        }
        let title = text(input, &["subject"]);
        let status = status(&input["status"]);
        match self.tasks.iter_mut().find(|t| t.id == id) {
            Some(task) => {
                task.title = title.unwrap_or_else(|| task.title.clone());
                task.status = status.unwrap_or(task.status);
            }
            // A task of an earlier turn: without a title there is nothing to show.
            None => self.tasks.push(SubTask {
                id,
                title: title?,
                status: status.unwrap_or(SubTaskStatus::Pending),
            }),
        }
        Some(self.tasks.clone())
    }
}

fn status(value: &Value) -> Option<SubTaskStatus> {
    match value.as_str()? {
        "pending" => Some(SubTaskStatus::Pending),
        "in_progress" => Some(SubTaskStatus::InProgress),
        "completed" => Some(SubTaskStatus::Completed),
        _ => None,
    }
}

/// An id, which can come as text or as a number.
fn id(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// The first of `keys` that has text.
fn text(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|key| input[key].as_str())
        .map(str::trim)
        .find(|t| !t.is_empty())
        .map(String::from)
}
