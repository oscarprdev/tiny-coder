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
                    active: text(input, &["activeForm"]),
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
                            active: text(todo, &["activeForm"]),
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
        let active = text(input, &["activeForm"]);
        match self.tasks.iter_mut().find(|t| t.id == id) {
            Some(task) => {
                // A new subject makes the old wording stale.
                if title.as_ref().is_some_and(|t| *t != task.title) {
                    task.active = None;
                }
                task.active = active.or_else(|| task.active.take());
                task.title = title.unwrap_or_else(|| task.title.clone());
                task.status = status.unwrap_or(task.status);
            }
            // A task of an earlier turn: without a title there is nothing to show.
            None => self.tasks.push(SubTask {
                id,
                title: title?,
                status: status.unwrap_or(SubTaskStatus::Pending),
                active,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shown(tasks: Option<Vec<SubTask>>) -> Vec<(String, SubTaskStatus)> {
        tasks
            .expect("the list changed")
            .into_iter()
            .map(|t| (t.title, t.status))
            .collect()
    }

    #[test]
    fn todo_write_replaces_the_list() {
        let mut list = TaskList::default();
        let input = json!({ "todos": [
            { "content": "Read", "status": "completed" },
            { "content": "Write", "status": "in_progress" },
        ] });
        assert_eq!(
            shown(list.call("c", "TodoWrite", &input)),
            [
                ("Read".to_string(), SubTaskStatus::Completed),
                ("Write".to_string(), SubTaskStatus::InProgress)
            ]
        );
        let input = json!({ "todos": [{ "content": "Test", "status": "pending" }] });
        assert_eq!(
            shown(list.call("c", "TodoWrite", &input)),
            [("Test".to_string(), SubTaskStatus::Pending)]
        );
    }

    fn wording(tasks: Option<Vec<SubTask>>) -> Option<String> {
        tasks.expect("the list changed").remove(0).active
    }

    #[test]
    fn todo_write_and_task_create_read_the_active_wording() {
        let mut list = TaskList::default();
        let input = json!({ "todos": [
            { "content": "Read", "status": "in_progress", "activeForm": "Reading" },
        ] });
        assert_eq!(
            wording(list.call("a", "TodoWrite", &input)).as_deref(),
            Some("Reading")
        );
        let mut list = TaskList::default();
        let input = json!({ "subject": "Write", "activeForm": "Writing" });
        list.call("b", "TaskCreate", &input);
        assert_eq!(
            wording(list.result("b", false, &Value::Null)).as_deref(),
            Some("Writing")
        );
    }

    #[test]
    fn updates_keep_the_active_wording_until_it_goes_stale() {
        let mut list = TaskList::default();
        list.call(
            "a",
            "TaskCreate",
            &json!({ "subject": "Write", "activeForm": "Writing" }),
        );
        list.result("a", false, &Value::Null);
        let mut update = |input: Value| wording(list.call("u", "TaskUpdate", &input));
        let status = json!({ "taskId": "1", "status": "in_progress" });
        assert_eq!(update(status).as_deref(), Some("Writing"));
        let same = json!({ "taskId": "1", "subject": "Write" });
        assert_eq!(update(same).as_deref(), Some("Writing"));
        let both = json!({ "taskId": "1", "subject": "Test", "activeForm": "Testing" });
        assert_eq!(update(both).as_deref(), Some("Testing"));
        let renamed = json!({ "taskId": "1", "subject": "Ship" });
        assert_eq!(update(renamed), None);
    }

    #[test]
    fn a_saved_task_without_active_wording_still_reads() {
        let saved = json!({ "id": "1", "title": "Read", "status": "pending" });
        let task: SubTask = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(task.active, None);
        assert_eq!(serde_json::to_value(&task).unwrap(), saved);
    }

    #[test]
    fn deleted_and_failed_tasks_leave_the_list() {
        let mut list = TaskList::default();
        for call in ["a", "b"] {
            list.call(call, "TaskCreate", &json!({ "subject": call }));
        }
        assert_eq!(list.result("a", true, &Value::Null), None);
        // Without an id in the result it takes its place in the list.
        assert_eq!(shown(list.result("b", false, &Value::Null)).len(), 1);
        let gone = json!({ "taskId": 1, "status": "deleted" });
        assert!(shown(list.call("c", "TaskUpdate", &gone)).is_empty());
        // A task of an earlier turn has no title to show.
        let unknown = json!({ "taskId": "9", "status": "completed" });
        assert_eq!(list.call("d", "TaskUpdate", &unknown), None);
    }
}
