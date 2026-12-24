//! Projects, worktrees and threads, persisted as one JSON file in the app data dir.
//! Plain Rust, no Tauri types.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::{
    Message, MessageRole, Project, Provider, RunSession, Thread, ThreadSummary, Workspace,
    Worktree,
};
use crate::services::parallel;
use crate::services::provider::{Permission, Session};

pub const DEFAULT_THREAD_TITLE: &str = "New thread";
const MAX_TITLE_LEN: usize = 120;
/// The longest message a turn takes.
pub const MAX_PROMPT_LEN: usize = 100_000;

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A message made now, with nothing but its text.
pub fn new_message(role: MessageRole, text: String) -> Message {
    Message {
        id: new_id(),
        role,
        text,
        created_at: now_millis(),
        references: Vec::new(),
        comments: Vec::new(),
        attachments: Vec::new(),
        step: None,
        duration_ms: None,
        model: None,
        run: None,
        continues: None,
    }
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
        self.push_thread(project_id, worktree_id, DEFAULT_THREAD_TITLE.to_string(), None)
    }

    /// A thread with its pickers already set, for a message that comes from another one.
    pub fn create_thread_as(
        &mut self,
        project_id: &str,
        worktree_id: Option<&str>,
        model: &str,
        effort: &str,
        permission: Permission,
    ) -> AppResult<ThreadSummary> {
        let id = self.create_thread(project_id, worktree_id)?.id;
        let thread = self.thread_mut(&id)?;
        thread.model = Some(model.to_string());
        thread.effort = Some(effort.to_string());
        thread.permission = Some(permission);
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    /// The thread an automation makes for its runs.
    pub fn create_automation_thread(
        &mut self,
        project_id: &str,
        worktree_id: Option<&str>,
        automation_id: &str,
        title: &str,
    ) -> AppResult<ThreadSummary> {
        let title = clean_title(title)?;
        let automation_id = Some(automation_id.to_string());
        self.push_thread(project_id, worktree_id, title, automation_id)
    }

    fn push_thread(
        &mut self,
        project_id: &str,
        worktree_id: Option<&str>,
        title: String,
        automation_id: Option<String>,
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
            title,
            created_at: now,
            updated_at: now,
            worktree_id: worktree_id.map(str::to_string),
            automation_id,
            messages: Vec::new(),
            model: None,
            effort: None,
            permission: None,
            session_id: None,
            session_tokens: None,
            turn_model: None,
            untold: Vec::new(),
            run_sessions: Default::default(),
        };
        let summary = ThreadSummary::from(&thread);
        self.data.threads.push(thread);
        self.save()?;
        Ok(summary)
    }

    /// The threads a removed project or worktree takes along.
    pub fn threads_in(&self, folder_id: &str) -> Vec<String> {
        let inside = |t: &&Thread| {
            t.project_id == folder_id || t.worktree_id.as_deref() == Some(folder_id)
        };
        let threads = self.data.threads.iter().filter(inside);
        threads.map(|t| t.id.clone()).collect()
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

    /// Deletes the threads an automation made, in one write, and returns their ids.
    pub fn delete_automation_threads(&mut self, automation_id: &str) -> AppResult<Vec<String>> {
        let made = |t: &Thread| t.automation_id.as_deref() == Some(automation_id);
        let threads = self.data.threads.iter().filter(|t| made(t));
        let gone: Vec<String> = threads.map(|t| t.id.clone()).collect();
        if !gone.is_empty() {
            self.data.threads.retain(|t| !made(t));
            self.save()?;
        }
        Ok(gone)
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
        record_turn(thread, model, effort, permission, session);
        if thread.title == DEFAULT_THREAD_TITLE && thread.messages.is_empty() {
            if let Some(first) = messages.iter().find(|m| m.role == MessageRole::User) {
                thread.title = title_from_prompt(&first.text);
            }
        }
        thread.messages.extend(messages);
        self.touch(thread_id)
    }

    /// Saves what a turn did, right under the user's message it answers (`anchor`), as a message
    /// run in parallel may have been saved below that one meanwhile. `told` are the parallel runs
    /// its prompt told about: known from now on, if the turn reached the agent. `false` when that
    /// message is gone (a cleaned thread): then nothing is kept, not the session either.
    #[allow(clippy::too_many_arguments)]
    pub fn finish_turn(
        &mut self,
        thread_id: &str,
        anchor: &str,
        reply: Vec<Message>,
        model: &str,
        effort: &str,
        permission: Permission,
        session: Option<Session>,
        told: &[String],
    ) -> AppResult<(ThreadSummary, bool)> {
        let thread = self.thread_mut(thread_id)?;
        let Some(at) = place_under(&thread.messages, anchor) else {
            return Ok((ThreadSummary::from(&*thread), false));
        };
        if session.is_some() {
            thread.untold.retain(|run| !told.contains(run));
        }
        record_turn(thread, model, effort, permission, session);
        thread.messages.splice(at..at, reply);
        self.touch(thread_id).map(|summary| (summary, true))
    }

    /// Saves the message a parallel run starts with. The thread's session and model stay as they
    /// are: those are its own agent's.
    pub fn start_run(&mut self, thread_id: &str, message: Message) -> AppResult<ThreadSummary> {
        self.thread_mut(thread_id)?.messages.push(message);
        self.touch(thread_id)
    }

    /// Saves what a parallel run did under the message it started with, and remembers that the
    /// thread's own agent has to be told. Its `session` is kept to answer what it asked. A run that
    /// `continues` another takes that one's place, and its session when none came back, unless it
    /// failed: then that one keeps its own, to be answered again. `false` when that message is gone
    /// (a cleaned thread): then nothing is saved.
    pub fn finish_run(
        &mut self,
        thread_id: &str,
        anchor: &str,
        run: &str,
        reply: Vec<Message>,
        session: Option<RunSession>,
        continues: Option<&str>,
    ) -> AppResult<(ThreadSummary, bool)> {
        let thread = self.thread_mut(thread_id)?;
        let Some(at) = place_under(&thread.messages, anchor) else {
            return Ok((ThreadSummary::from(&*thread), false));
        };
        let failed = continues.is_some() && !parallel::ended_well(&reply, run);
        thread.messages.splice(at..at, reply);
        thread.untold.push(run.to_string());
        if !failed {
            let before = continues.and_then(|old| thread.run_sessions.remove(old));
            if let Some(session) = session.or(before) {
                thread.run_sessions.insert(run.to_string(), session);
            }
        }
        self.touch(thread_id).map(|summary| (summary, true))
    }

    /// Marks the thread as changed now and saves.
    fn touch(&mut self, thread_id: &str) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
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
        thread.untold.clear();
        thread.run_sessions.clear();
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }

    /// Ends a summary run: the divider says "Summarized thread" and the session moves on
    /// (`/compact` keeps the conversation under a new id), or, when the run failed, the
    /// divider goes and the error messages take its place. Nothing is kept when the divider is
    /// gone: the thread was cleaned meanwhile.
    pub fn finish_summary(
        &mut self,
        thread_id: &str,
        divider_id: &str,
        done_text: &str,
        reply: Vec<Message>,
        session: Option<Session>,
    ) -> AppResult<ThreadSummary> {
        let thread = self.thread_mut(thread_id)?;
        let Some(at) = thread.messages.iter().position(|m| m.id == divider_id) else {
            return Ok(ThreadSummary::from(&*thread));
        };
        match session {
            Some(_) => {
                thread.set_session(session);
                thread.messages[at].text = done_text.to_string();
            }
            None => {
                thread.messages.splice(at..=at, reply);
            }
        }
        thread.updated_at = now_millis();
        let summary = ThreadSummary::from(&*thread);
        self.save()?;
        Ok(summary)
    }
}

/// Where what answers the message `id` goes; `None` when it is gone.
fn place_under(messages: &[Message], id: &str) -> Option<usize> {
    messages.iter().position(|m| m.id == id).map(|at| at + 1)
}

/// Records how a turn ran and, when the agent returned one, its session.
fn record_turn(
    thread: &mut Thread,
    model: &str,
    effort: &str,
    permission: Permission,
    session: Option<Session>,
) {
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
}

fn clean_title(title: &str) -> AppResult<String> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput("A thread needs a title".into()));
    }
    Ok(title.chars().take(MAX_TITLE_LEN).collect())
}

pub(crate) fn title_from_prompt(prompt: &str) -> String {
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
    use crate::models::{StepKind, ToolStep};

    fn session(id: &str) -> Session {
        id.to_string().into()
    }

    #[test]
    fn deleting_an_automations_threads_leaves_the_others() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("workspace.json");
        let mut store = WorkspaceStore::load(file.clone()).expect("store");
        let project = store.add_project(&dir).expect("project");
        let own = store.create_thread(&project.id, None).expect("thread").id;
        let mut made = |automation: &str| {
            let thread = store.create_automation_thread(&project.id, None, automation, "Run");
            thread.expect("thread")
        };
        let first = made("a");
        let second = made("a");
        let other = made("b").id;
        assert_eq!(first.automation_id.as_deref(), Some("a"));

        let gone = store.delete_automation_threads("a").expect("delete");
        assert_eq!(gone, [first.id, second.id]);
        // As saved, not only as held.
        let store = WorkspaceStore::load(file).expect("store");
        let left: Vec<_> = store.snapshot().threads.into_iter().map(|t| t.id).collect();
        assert_eq!(left, [own, other]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_thread_taking_over_a_message_starts_with_its_settings() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("workspace.json");
        let mut store = WorkspaceStore::load(file.clone()).expect("store");
        let project = store.add_project(&dir).expect("project");

        let made = store
            .create_thread_as(&project.id, None, "claude-gone", "max", Permission::Full)
            .expect("thread");
        assert_eq!(made.model.as_deref(), Some("claude-gone"));

        // As saved, and with no turn yet: no divider, no session.
        let mut store = WorkspaceStore::load(file).expect("store");
        let thread = store.thread(&made.id).expect("thread");
        assert_eq!(thread.model.as_deref(), Some("claude-gone"));
        assert_eq!(thread.effort.as_deref(), Some("max"));
        assert_eq!(thread.permission, Some(Permission::Full));
        assert_eq!(thread.turn_model, None);

        let _ = std::fs::remove_dir_all(&dir);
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
            run: None,
            continues: None,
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
    fn replies_go_under_their_own_message_and_the_agent_hears_of_the_runs() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut store = WorkspaceStore::load(dir.join("workspace.json")).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let ask = new_message(MessageRole::User, "main".into());
        let parallel = Message {
            run: Some("r".into()),
            ..new_message(MessageRole::User, "parallel".into())
        };
        let (main_id, run_id) = (ask.id.clone(), parallel.id.clone());
        let answer = |text: &str| vec![new_message(MessageRole::Assistant, text.into())];
        let texts = |store: &WorkspaceStore| -> Vec<String> {
            let thread = store.thread(&id).expect("thread");
            thread.messages.iter().map(|m| m.text.clone()).collect()
        };
        let level = Permission::Edit;
        store
            .append_messages(&id, vec![ask], "sonnet", "high", level, None)
            .expect("append");
        store.start_run(&id, parallel).expect("start");
        let (_, kept) = store
            .finish_run(&id, &run_id, "r", answer("from the run"), None, None)
            .expect("finish");
        assert!(kept);
        // A turn that never reached the agent told it nothing.
        let told = ["r".to_string()];
        let finish = |store: &mut WorkspaceStore, text, session| {
            store
                .finish_turn(&id, &main_id, answer(text), "sonnet", "high", level, session, &told)
                .expect("finish")
                .1
        };
        assert!(finish(&mut store, "failed", None));
        assert_eq!(store.thread(&id).expect("thread").untold, told);
        assert!(finish(&mut store, "from main", Some(session("s1"))));
        assert!(store.thread(&id).expect("thread").untold.is_empty());
        assert_eq!(
            texts(&store),
            ["main", "from main", "failed", "parallel", "from the run"]
        );

        // Cleaned while they ran: what they did goes with the conversation, the session too.
        store.clear_thread(&id).expect("clear");
        let (_, kept) = store
            .finish_run(&id, &run_id, "r", answer("late"), None, None)
            .expect("finish");
        assert!(!kept);
        assert!(!finish(&mut store, "late", Some(session("s2"))));
        let summary = store.finish_summary(&id, "gone", "Done", answer("late"), Some(session("s3")));
        summary.expect("finish");
        let thread = store.thread(&id).expect("thread");
        assert!(thread.messages.is_empty() && thread.untold.is_empty());
        assert_eq!((&thread.session_id, &thread.turn_model), (&None, &None));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_runs_session_is_kept_moved_carried_over_and_cleared() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-test-{}", new_id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("workspace.json");
        let mut store = WorkspaceStore::load(file.clone()).expect("store");
        let project = store.add_project(&dir).expect("project");
        let id = store.create_thread(&project.id, None).expect("thread").id;
        let kept = |id: &str| RunSession::new(session(id), "sonnet");
        // `failed`: none when nothing came of it.
        let finish =
            |store: &mut WorkspaceStore, run: &str, session, continues, failed: Option<bool>| {
                let ask = Message {
                    run: Some(run.into()),
                    ..new_message(MessageRole::User, run.into())
                };
                let anchor = ask.id.clone();
                store.start_run(&id, ask).expect("start");
                let reply = failed.map(|is_error| Message {
                    step: Some(ToolStep {
                        is_error,
                        ..ToolStep::new(run.into(), StepKind::Agent, "Agent".into(), String::new())
                    }),
                    ..new_message(MessageRole::Step, String::new())
                });
                let reply = reply.into_iter().collect();
                store
                    .finish_run(&id, &anchor, run, reply, session, continues)
                    .expect("finish");
                let sessions = &store.thread(&id).expect("thread").run_sessions;
                sessions.clone().into_iter().collect::<Vec<_>>()
            };

        assert_eq!(
            finish(&mut store, "a", Some(kept("s1")), None, Some(true)),
            [("a".to_string(), kept("s1"))]
        );
        // Left where it was by one that failed, or saved nothing.
        for failed in [Some(true), None] {
            assert_eq!(
                finish(&mut store, "f", Some(kept("s9")), Some("a"), failed),
                [("a".to_string(), kept("s1"))]
            );
        }
        // Moved on by the run that continues it.
        assert_eq!(
            finish(&mut store, "b", Some(kept("s2")), Some("a"), Some(false)),
            [("b".to_string(), kept("s2"))]
        );
        // Carried over when none came back.
        assert_eq!(
            finish(&mut store, "c", None, Some("b"), Some(false)),
            [("c".to_string(), kept("s2"))]
        );
        // As saved, and the thread's own session is another thing.
        let mut store = WorkspaceStore::load(file).expect("store");
        let thread = store.thread(&id).expect("thread");
        assert_eq!(thread.run_sessions.get("c"), Some(&kept("s2")));
        assert_eq!(thread.session_id, None);
        store.clear_thread(&id).expect("clear");
        assert!(store.thread(&id).expect("thread").run_sessions.is_empty());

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
            run: None,
            continues: None,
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
            run: None,
            continues: None,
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
