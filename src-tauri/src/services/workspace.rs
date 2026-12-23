//! Projects, worktrees and threads, persisted as one JSON file in the app data dir.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::services::provider::{Permission, Session};
use crate::models::{
    Message, MessageRole, Project, Provider, Thread, ThreadSummary, Workspace,
    Worktree,
};

pub const DEFAULT_THREAD_TITLE: &str = "New thread";
const MAX_TITLE_LEN: usize = 120;

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct WorkspaceData {
    #[serde(default)]
    projects: Vec<Project>,
    #[serde(default)]
    worktrees: Vec<Worktree>,
    #[serde(default)]
    threads: Vec<Thread>,
}

pub struct WorkspaceStore {
    file: PathBuf,
    data: WorkspaceData,
}

impl WorkspaceStore {
    /// Loads the store from `file`, starting empty when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let data = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("workspace file is corrupt, starting empty: {e}");
                WorkspaceData::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => WorkspaceData::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self { file, data })
    }

    fn save(&self) -> AppResult<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec(&self.data)?)?;
        fs::rename(&tmp, &self.file)?;
        Ok(())
    }

    pub fn snapshot(&self) -> Workspace {
        Workspace {
            projects: self.data.projects.clone(),
            worktrees: self.data.worktrees.clone(),
            threads: self.data.threads.iter().map(ThreadSummary::from).collect(),
        }
    }

    pub fn project(&self, project_id: &str) -> AppResult<&Project> {
        self.data
            .projects
            .iter()
            .find(|p| p.id == project_id)
            .ok_or_else(|| AppError::NotFound("Project not found".into()))
    }

    pub fn worktree(&self, worktree_id: &str) -> AppResult<&Worktree> {
        self.data
            .worktrees
            .iter()
            .find(|w| w.id == worktree_id)
            .ok_or_else(|| AppError::NotFound("Worktree not found".into()))
    }

    /// Absolute root of a project or of one of its worktrees; commands resolve
    /// every relative path against it, so they work on either id.
    pub fn project_root(&self, id: &str) -> AppResult<PathBuf> {
        let path = match self.data.projects.iter().find(|p| p.id == id) {
            Some(project) => &project.path,
            None => &self.worktree(id)?.path,
        };
        let root = PathBuf::from(path);
        if !root.is_dir() {
            return Err(AppError::NotFound("The folder no longer exists".into()));
        }
        Ok(root)
    }

    /// Adds a folder as a project, or returns the existing project for that folder.
    pub fn add_project(&mut self, folder: &Path) -> AppResult<Project> {
        let canonical = folder
            .canonicalize()
            .map_err(|_| AppError::NotFound("Folder not found".into()))?;
        if !canonical.is_dir() {
            return Err(AppError::InvalidInput("A project must be a folder".into()));
        }
        let path = canonical.to_string_lossy().to_string();
        if let Some(existing) = self.data.projects.iter().find(|p| p.path == path) {
            return Ok(existing.clone());
        }
        let name = canonical
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone());
        let project = Project {
            id: new_id(),
            name,
            path,
            added_at: now_millis(),
        };
        self.data.projects.push(project.clone());
        self.save()?;
        Ok(project)
    }

    pub fn remove_project(&mut self, project_id: &str) -> AppResult<()> {
        self.project(project_id)?;
        self.data.projects.retain(|p| p.id != project_id);
        self.data.worktrees.retain(|w| w.project_id != project_id);
        self.data.threads.retain(|t| t.project_id != project_id);
        self.save()
    }

    pub fn add_worktree(
        &mut self,
        project_id: &str,
        name: &str,
        path: &Path,
    ) -> AppResult<Worktree> {
        self.project(project_id)?;
        let worktree = Worktree {
            id: new_id(),
            project_id: project_id.to_string(),
            name: name.to_string(),
            path: path.to_string_lossy().to_string(),
            created_at: now_millis(),
        };
        self.data.worktrees.push(worktree.clone());
        self.save()?;
        Ok(worktree)
    }

    /// Forgets a worktree and its threads. The folder is removed by git, not here.
    pub fn forget_worktree(&mut self, worktree_id: &str) -> AppResult<()> {
        self.worktree(worktree_id)?;
        self.data.worktrees.retain(|w| w.id != worktree_id);
        self.data
            .threads
            .retain(|t| t.worktree_id.as_deref() != Some(worktree_id));
        self.save()
    }

    pub fn create_thread(
        &mut self,
        project_id: &str,
        worktree_id: Option<&str>,
    ) -> AppResult<ThreadSummary> {
        self.project(project_id)?;
        if let Some(id) = worktree_id {
            if self.worktree(id)?.project_id != project_id {
                return Err(AppError::InvalidInput(
                    "That worktree belongs to another project".into(),
                ));
            }
        }
        let now = now_millis();
        let thread = Thread {
            id: new_id(),
            project_id: project_id.to_string(),
            title: DEFAULT_THREAD_TITLE.to_string(),
            created_at: now,
            updated_at: now,
            worktree_id: worktree_id.map(str::to_string),
            messages: Vec::new(),
            model: None,
            effort: None,
            permission: None,
            session_id: None,
            session_tokens: None,
            turn_model: None,
        };
        let summary = ThreadSummary::from(&thread);
        self.data.threads.push(thread);
        self.save()?;
        Ok(summary)
    }

    pub fn thread(&self, thread_id: &str) -> AppResult<&Thread> {
        self.data
            .threads
            .iter()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| AppError::NotFound("Thread not found".into()))
    }

    fn thread_mut(&mut self, thread_id: &str) -> AppResult<&mut Thread> {
        self.data
            .threads
            .iter_mut()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| AppError::NotFound("Thread not found".into()))
    }

    pub fn rename_thread(&mut self, thread_id: &str, title: &str) -> AppResult<ThreadSummary> {
        let title = clean_title(title)?;
        let thread = self.thread_mut(thread_id)?;
        thread.title = title;
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    pub fn delete_thread(&mut self, thread_id: &str) -> AppResult<()> {
        self.thread(thread_id)?;
        self.data.threads.retain(|t| t.id != thread_id);
        self.save()
    }

    pub fn set_thread_model(&mut self, thread_id: &str, model: &str) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        thread.model = Some(model.to_string());
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    pub fn set_thread_effort(&mut self, thread_id: &str, effort: &str) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        thread.effort = Some(effort.to_string());
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    pub fn set_thread_permission(&mut self, thread_id: &str, permission: Permission) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        thread.permission = Some(permission);
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    /// Appends messages and, on the first user message, titles the thread after it.
    /// Records the model and effort used and, when the agent returned one, its session.
    pub fn append_messages(
        &mut self,
        thread_id: &str,
        messages: Vec<Message>,
        model: &str,
        effort: &str,
        permission: Permission,
        session: Option<Session>,
    ) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        // A session belongs to the agent that made it.
        let switched = thread
            .turn_model
            .as_deref()
            .is_some_and(|last| Provider::of_model(last) != Provider::of_model(model));
        if switched {
            thread.set_session(None);
        }
        thread.model = Some(model.to_string());
        thread.turn_model = Some(model.to_string());
        thread.effort = Some(effort.to_string());
        thread.permission = Some(permission);
        if session.is_some() {
            thread.set_session(session);
        }
        if thread.title == DEFAULT_THREAD_TITLE && thread.messages.is_empty() {
            if let Some(first) = messages.iter().find(|m| m.role == MessageRole::User) {
                thread.title = title_from_prompt(&first.text);
            }
        }
        thread.messages.extend(messages);
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    /// The `clean` command: drops every message and the agent's session, so the next turn
    /// starts from nothing. Title, model, effort and permission stay.
    pub fn clear_thread(&mut self, thread_id: &str) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        thread.messages.clear();
        thread.set_session(None);
        thread.turn_model = None;
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    /// Ends a summary run: the divider says "Summarized thread" and the session moves on
    /// (`/compact` keeps the conversation under a new id), or, when the run failed, the
    /// divider goes and the error messages take its place.
    pub fn finish_summary(
        &mut self,
        thread_id: &str,
        divider_id: &str,
        done_text: &str,
        reply: Vec<Message>,
        session: Option<Session>,
    ) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        match session {
            Some(_) => {
                thread.set_session(session);
                if let Some(divider) = thread.messages.iter_mut().find(|m| m.id == divider_id) {
                    divider.text = done_text.to_string();
                }
            }
            None => {
                thread.messages.retain(|m| m.id != divider_id);
                thread.messages.extend(reply);
            }
        }
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }
}

fn clean_title(title: &str) -> AppResult<String> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput("A thread needs a title".into()));
    }
    Ok(title.chars().take(MAX_TITLE_LEN).collect())
}

fn title_from_prompt(prompt: &str) -> String {
    let line = prompt
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim();
    let mut title: String = line.chars().take(48).collect();
    if line.chars().count() > 48 {
        title = format!("{}…", title.trim_end());
    }
    if title.is_empty() {
        DEFAULT_THREAD_TITLE.to_string()
    } else {
        title
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str) -> Session {
        id.to_string().into()
    }

    #[test]
    fn another_agent_does_not_inherit_the_session() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut store = WorkspaceStore::load(dir.join("workspace.json")).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let append = |store: &mut WorkspaceStore, model: &str, id_of_session: Option<&str>| {
            store
                .append_messages(&id, vec![], model, "high", Permission::Edit, id_of_session.map(session))
                .expect("append");
        };

        append(&mut store, "sonnet", Some("claude-session"));
        // The same agent keeps its session, even when a turn returns none (a stopped turn).
        append(&mut store, "opus", None);
        assert_eq!(
            store.thread(&id).expect("thread").session_id.as_deref(),
            Some("claude-session")
        );
        // Another agent starts fresh.
        append(&mut store, "openai:gpt-6.2-sol", None);
        assert_eq!(store.thread(&id).expect("thread").session_id, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_thread_of_a_removed_provider_loads_and_starts_afresh() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("workspace.json");
        let mut store = WorkspaceStore::load(file.clone()).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let divider = Message {
            id: new_id(),
            role: MessageRole::Model,
            text: "Grok".into(),
            created_at: now_millis(),
            references: Vec::new(),
            comments: Vec::new(),
            attachments: Vec::new(),
            step: None,
            duration_ms: None,
            model: Some("grok:default".into()),
        };
        store
            .append_messages(&id, vec![divider], "grok:default", "high", Permission::Edit, Some(session("g1")))
            .expect("append");
        drop(store);

        let mut store = WorkspaceStore::load(file).expect("store");
        let thread = store.thread(&id).expect("thread");
        assert_eq!(thread.model.as_deref(), Some("grok:default"));
        assert_eq!(thread.messages.len(), 1);
        store
            .append_messages(&id, vec![], "sonnet", "high", Permission::Edit, None)
            .expect("append");
        assert_eq!(store.thread(&id).expect("thread").session_id, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clean_drops_messages_and_the_session() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut store = WorkspaceStore::load(dir.join("workspace.json")).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let hello = Message {
            id: new_id(),
            role: MessageRole::User,
            text: "hello".into(),
            created_at: now_millis(),
            references: Vec::new(),
            comments: Vec::new(),
            attachments: Vec::new(),
            step: None,
            duration_ms: None,
            model: None,
        };
        store
            .append_messages(&id, vec![hello], "sonnet", "high", Permission::Edit, Some(session("s1")))
            .expect("append");
        assert_eq!(store.thread(&id).expect("thread").messages.len(), 1);

        let summary = store.clear_thread(&id).expect("clear");
        let thread = store.thread(&id).expect("thread");
        assert!(thread.messages.is_empty());
        assert_eq!(thread.session_id, None);
        assert_eq!(thread.turn_model, None);
        assert_eq!(summary.message_count, 0);
        // The model the user picked stays.
        assert_eq!(thread.model.as_deref(), Some("sonnet"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_summary_run_ends_with_a_done_divider_or_the_error() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut store = WorkspaceStore::load(dir.join("workspace.json")).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let message = |role, text: &str| Message {
            id: new_id(),
            role,
            text: text.into(),
            created_at: now_millis(),
            references: Vec::new(),
            comments: Vec::new(),
            attachments: Vec::new(),
            step: None,
            duration_ms: None,
            model: None,
        };
        let divider = message(MessageRole::Summary, "Summarizing thread...");
        let divider_id = divider.id.clone();
        store
            .append_messages(&id, vec![divider], "sonnet", "high", Permission::Edit, Some(session("old")))
            .expect("append");

        store
            .finish_summary(&id, &divider_id, "Summarized thread", vec![], Some(session("new")))
            .expect("finish");
        let thread = store.thread(&id).expect("thread");
        assert_eq!(thread.messages[0].text, "Summarized thread");
        assert_eq!(thread.session_id.as_deref(), Some("new"));

        let failed = vec![message(MessageRole::Assistant, "Claude Code failed")];
        store
            .finish_summary(&id, &divider_id, "Summarized thread", failed, None)
            .expect("finish");
        let thread = store.thread(&id).expect("thread");
        assert_eq!(thread.messages.len(), 1);
        assert_eq!(thread.messages[0].role, MessageRole::Assistant);
        assert_eq!(thread.session_id.as_deref(), Some("new"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
