//! Serde types shared across commands. Mirrored in `src/lib/types.ts`.

use serde::{Deserialize, Serialize};

use crate::services::connector::ConnectionState;
use crate::services::provider::{LoginOutcome, Permission, Session};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    /// Absolute, canonical path. Shown in the UI; never accepted back from the webview.
    pub path: String,
    pub added_at: i64,
}

/// A git worktree of a project, checked out under `~/.tiny-coder/worktrees`.
/// Its id resolves to its folder just like a project id does.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub id: String,
    pub project_id: String,
    /// The branch it was created for, shown in the sidebar.
    pub name: String,
    /// Absolute, canonical path. Shown in the UI; never accepted back from the webview.
    pub path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Assistant,
    /// Muted activity lines such as "Ran 3 commands".
    Activity,
    /// A divider saying the model changed; the text is the new model's name.
    Model,
    /// A divider for a `/compact` run: "Summarizing thread..." then "Summarized thread".
    Summary,
    /// One thing the agent did while working (read, edit, command...); see `Message::step`.
    Step,
}

/// What a step did; picks its icon and wording in the chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    Read,
    Edit,
    Write,
    Run,
    Search,
    Web,
    Agent,
    /// The agent thinking; the text is not shared, only how long it took.
    Thought,
    Other,
}

/// One tool call of a turn, shown as a row in the chat: what the agent did and how it went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStep {
    /// The tool call's id, to match its result.
    pub id: String,
    pub kind: StepKind,
    /// The tool's own name ("Bash", "Edit", an MCP tool...).
    pub name: String,
    /// What it acted on: a path, command, pattern, query or URL.
    pub target: String,
    /// An edit's removed text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_text: Option<String>,
    /// An edit's added text, or a written file's content.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_text: Option<String>,
    /// What the tool returned, clipped; `None` while it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(default)]
    pub is_error: bool,
    /// How long it took.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// The sub-agent call this step ran in (the id of its `Agent` step); `None` on the main thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// A second piece of context: a command's description, a sub-agent's type, where a search looked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// How much a sub-agent has done, updated while it works.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<StepProgress>,
    /// What a sub-agent was asked to do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// Something a sub-agent said. Such a step has no tool call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The agent's checklist. Set only on the turn's one checklist step, which has no tool call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<Vec<SubTask>>,
    /// The skill the agent loaded, on the step that loads one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
    /// The model it was loaded for, which tells whose skill it is. `None` is one of Claude's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_model: Option<String>,
}

impl ToolStep {
    /// A step that just started and has nothing to show yet but its name and target.
    pub fn new(id: String, kind: StepKind, name: String, target: String) -> Self {
        ToolStep {
            id,
            kind,
            name,
            target,
            old_text: None,
            new_text: None,
            output: None,
            is_error: false,
            duration_ms: None,
            parent_id: None,
            detail: None,
            progress: None,
            prompt: None,
            text: None,
            tasks: None,
            skill: None,
            skill_model: None,
        }
    }
}

/// How much a sub-agent has done so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepProgress {
    pub tool_uses: u64,
    pub tokens: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubTaskStatus {
    Pending,
    InProgress,
    Completed,
}

/// One line of the agent's checklist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubTask {
    pub id: String,
    pub title: String,
    pub status: SubTaskStatus,
    /// How the agent words the task while on it ("Checking the current codebase").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<String>,
}

/// Code the user selected and sent with a message: a file and a span of lines.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeRef {
    /// Relative to the thread's folder, `/`-separated.
    pub path: String,
    pub start_line: u32,
    pub end_line: u32,
    /// The lines are old-file numbers of removed lines.
    #[serde(default)]
    pub removed: bool,
}

/// A pull request comment sent with a message: enough to name it and find it again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentRef {
    /// The pull request's number.
    pub number: u64,
    /// GitHub's id of the comment.
    pub comment_id: String,
    pub author: String,
    /// Where it was written; unset for GitHub, also in what older builds saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forge: Option<Forge>,
    /// The file it was written on, unset for one about the whole pull request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub role: MessageRole,
    pub text: String,
    pub created_at: i64,
    /// Code sent with a user message; the agent got the code, the chat shows the spans.
    #[serde(default)]
    pub references: Vec<CodeRef>,
    /// Pull request comments sent with a user message; the agent got what they say.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<CommentRef>,
    /// Files sent with a user message; the copies stay in the attachments folder, so the chat
    /// can show their cards again after a restart.
    #[serde(default)]
    pub attachments: Vec<AttachmentInfo>,
    /// The tool call a `Step` message shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<ToolStep>,
    /// How long the turn ran. Set on the last message the turn saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// The id of the model a `Model` message switched to. The older ones only have its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The bot that wrote a user message; `None` for the user's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    /// The parallel run it belongs to: set on the message the user ran in parallel and on all that
    /// run saved; see `services::parallel`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
}

/// Live progress of one agent turn, streamed to the chat while the agent works.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TurnEvent {
    /// More of the reply text.
    Delta { text: String },
    /// The agent started a new message (after a tool call): drop the text so far.
    Reset,
    /// A text block of the reply is complete: it becomes a message of its own and the
    /// text written so far starts over.
    Text { text: String },
    /// The agent started a step (a tool call, a thought).
    Step { step: Box<ToolStep> },
    /// What a step returned.
    #[serde(rename_all = "camelCase")]
    StepResult {
        id: String,
        output: String,
        is_error: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
    },
    /// How much a sub-agent has done so far.
    StepProgress { id: String, progress: StepProgress },
    /// The agent's checklist changed; this is all of it.
    Tasks { tasks: Vec<SubTask> },
    /// Why nothing is coming right now (a retry, a context summary). Never saved.
    Notice { text: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// `None` when the thread lives in the project folder itself. Every thread of a folder
    /// works on that folder's checked-out branch.
    // Older files also carry a per-thread `branch`; it is ignored when read.
    #[serde(default)]
    pub worktree_id: Option<String>,
    /// The automation that made it, whose deletion takes it along; `None` for the user's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<String>,
    /// The bot whose chat it is, or that started it; `None` for the rest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    #[serde(default)]
    pub messages: Vec<Message>,
    /// Model alias chosen for this thread; `None` until the user picks or sends.
    #[serde(default)]
    pub model: Option<String>,
    /// Effort level chosen for this thread; `None` until the user picks or sends.
    #[serde(default)]
    pub effort: Option<String>,
    /// Permission level chosen for this thread; `None` (older threads) runs as `Edit`.
    #[serde(default)]
    pub permission: Option<Permission>,
    /// The agent's conversation id, used to resume the thread's context.
    #[serde(default)]
    pub session_id: Option<String>,
    /// The tokens used in that conversation so far; see `Session`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_tokens: Option<u64>,
    /// The model the last turn ran with. `model` also follows the picker, so only this
    /// tells whether the next message switches models.
    #[serde(default)]
    pub turn_model: Option<String>,
    /// The parallel runs that ended and the thread's own agent has not been told about yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub untold: Vec<String>,
}

impl Thread {
    pub fn session(&self) -> Option<Session> {
        self.session_id.clone().map(|id| Session {
            id,
            tokens: self.session_tokens,
        })
    }

    pub fn set_session(&mut self, session: Option<Session>) {
        self.session_tokens = session.as_ref().and_then(|s| s.tokens);
        self.session_id = session.map(|s| s.id);
    }

    /// A copy for running a turn: the agent keeps the conversation itself, and a long history
    /// is not worth holding twice for as long as the turn lasts.
    pub fn without_messages(&self) -> Self {
        Thread {
            id: self.id.clone(),
            project_id: self.project_id.clone(),
            title: self.title.clone(),
            created_at: self.created_at,
            updated_at: self.updated_at,
            worktree_id: self.worktree_id.clone(),
            automation_id: self.automation_id.clone(),
            bot_id: self.bot_id.clone(),
            messages: Vec::new(),
            model: self.model.clone(),
            effort: self.effort.clone(),
            permission: self.permission,
            session_id: self.session_id.clone(),
            session_tokens: self.session_tokens,
            turn_model: self.turn_model.clone(),
            untold: Vec::new(),
        }
    }
}

/// An agent the user saved, with what it may do in each of its projects. Persisted in `bots.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub instructions: String,
    pub model: String,
    pub effort: String,
    /// The whole of what it may do. The first one is its home, where a new chat is made.
    pub projects: Vec<BotProject>,
    /// MCP servers its own turns always have, without an `@`.
    #[serde(default)]
    pub servers: Vec<String>,
    /// What was asked for it and the user has not answered.
    #[serde(default, deserialize_with = "known_requests")]
    pub requests: Vec<BotRequest>,
    /// Its chat; `None` until it is first opened.
    pub thread_id: Option<String>,
    /// The last activity event it was told.
    #[serde(default)]
    pub seen: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What the webview says of a bot.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInput {
    pub name: String,
    pub instructions: String,
    pub model: String,
    pub effort: String,
    pub projects: Vec<BotProject>,
    #[serde(default)]
    pub servers: Vec<String>,
}

impl Bot {
    /// Its policy in a project; `None` for one that is not its own.
    pub fn project(&self, project_id: &str) -> Option<&BotProject> {
        self.projects.iter().find(|p| p.project_id == project_id)
    }
}

/// What a bot may do in one project.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotProject {
    pub project_id: String,
    /// The level of what it starts there: threads and automations.
    pub permission: Permission,
    #[serde(deserialize_with = "known_abilities")]
    pub can: Vec<Ability>,
}

/// Something a bot is allowed to do besides reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ability {
    Worktrees,
    Threads,
    Automations,
    Schedule,
    OpenPullRequests,
    MergePullRequests,
    FixConflicts,
}

/// A name this build doesn't know is dropped, so it is never allowed by mistake.
fn known_abilities<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Vec<Ability>, D::Error> {
    let mut known = Vec::new();
    for name in Vec::<serde_json::Value>::deserialize(from)? {
        if let Ok(ability) = Ability::deserialize(name) {
            if !known.contains(&ability) {
                known.push(ability);
            }
        }
    }
    Ok(known)
}

/// Access asked for a bot, which only the user gives.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotRequest {
    pub id: String,
    pub access: Access,
    /// The reason in the asker's words, on one line.
    pub why: String,
    pub asked_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Access {
    Project {
        project_id: String,
    },
    Ability {
        project_id: String,
        ability: Ability,
    },
    Permission {
        project_id: String,
        permission: Permission,
    },
    Server {
        server_id: String,
    },
}

impl Access {
    /// The project it is about, if it is about one.
    pub fn project_id(&self) -> Option<&str> {
        match self {
            Access::Project { project_id }
            | Access::Ability { project_id, .. }
            | Access::Permission { project_id, .. } => Some(project_id),
            Access::Server { .. } => None,
        }
    }
}

/// A request of a kind or ability this build doesn't know is dropped.
fn known_requests<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Vec<BotRequest>, D::Error> {
    let saved = Vec::<serde_json::Value>::deserialize(from)?;
    let known = saved.into_iter().map(BotRequest::deserialize);
    Ok(known.filter_map(Result::ok).collect())
}

/// Something that happened in a project with a bot. See `services::activity`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    /// Grows, never reused.
    pub id: u64,
    pub at: i64,
    pub project_id: String,
    /// The project or the worktree it happened in.
    pub folder_id: Option<String>,
    pub thread_id: Option<String>,
    pub automation_id: Option<String>,
    pub kind: ActivityKind,
    pub title: String,
    pub detail: Option<String>,
    pub url: Option<String>,
}

impl ActivityEvent {
    /// Its id and time are given when it is recorded.
    pub fn new(project_id: &str, kind: ActivityKind, title: &str) -> Self {
        Self {
            id: 0,
            at: 0,
            project_id: project_id.to_string(),
            folder_id: None,
            thread_id: None,
            automation_id: None,
            kind,
            title: title.to_string(),
            detail: None,
            url: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
    AutomationStarted,
    AutomationCompleted,
    AutomationFailed,
    AutomationStopped,
    AutomationMissed,
    AutomationSkipped,
    TurnCompleted,
    TurnFailed,
    TurnStopped,
    PullRequestOpen,
    PullRequestMerged,
    PullRequestClosed,
    ChecksFailed,
    ChecksPassed,
    Conflicts,
    ConflictsSolved,
}

/// A bot and its chat, if it has one.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotChat {
    pub bot: Bot,
    pub thread: Option<ThreadSummary>,
}

/// A command of the user's own, run from the overview's Quick actions. Persisted in
/// `custom-actions.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAction {
    pub id: String,
    pub title: String,
    pub command: String,
}

/// A prompt that runs by itself on a schedule, in a thread of a project's folder or of one of its
/// worktrees. Persisted in `automations.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    /// Five fields: minute, hour, day of month, month, day of week.
    pub cron: String,
    /// The IANA name of the zone the schedule is read in.
    pub timezone: String,
    /// The first folder it runs in, see `targets`.
    pub project_id: String,
    pub worktree_id: Option<String>,
    /// Every run goes on in the same thread instead of starting one.
    pub reuse_thread: bool,
    /// Which branch its runs work on. Absent in those saved before there was a choice.
    #[serde(default)]
    pub branch: AutomationBranch,
    /// The thread the runs go on in there; `None` until the first run makes it.
    pub thread_id: Option<String>,
    /// The folders after the first, one per project. Apart from it, so a file with one folder
    /// reads the same in a build from before there were several.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more_targets: Vec<AutomationTarget>,
    /// The automations that run after this one, in order, in its thread. With any, it is the
    /// head of a workflow; theirs are not followed when they run as its steps.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<String>,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
    pub notify: AutomationNotify,
    /// What the UI calls Draft, else Ready. The name stays, as builds from before require it in
    /// the file.
    pub paused: bool,
    pub created_at: i64,
    pub updated_at: i64,
    /// `None` while a draft.
    pub next_run_at: Option<i64>,
    /// Newest first.
    pub runs: Vec<AutomationRun>,
    /// The built-in template it was registered from; absent in the user's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
}

/// Which branch a run works on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutomationBranch {
    /// In the picked folder, on whatever it has checked out.
    #[default]
    #[serde(alias = "main")]
    Current,
    /// Each run makes a `feat/<number>` branch in a worktree of its own.
    New,
}

/// A folder an automation runs in: a project's own, or one of its worktrees.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationTarget {
    pub project_id: String,
    pub worktree_id: Option<String>,
    /// The thread the runs go on in there.
    pub thread_id: Option<String>,
}

impl Automation {
    /// Every folder it runs in, the first one first.
    pub fn targets(&self) -> Vec<AutomationTarget> {
        let first = AutomationTarget {
            project_id: self.project_id.clone(),
            worktree_id: self.worktree_id.clone(),
            thread_id: self.thread_id.clone(),
        };
        std::iter::once(first)
            .chain(self.more_targets.iter().cloned())
            .collect()
    }

    /// Nothing changes when `targets` is empty: it always has a folder.
    pub fn set_targets(&mut self, targets: Vec<AutomationTarget>) {
        let mut targets = targets.into_iter();
        let Some(first) = targets.next() else { return };
        self.project_id = first.project_id;
        self.worktree_id = first.worktree_id;
        self.thread_id = first.thread_id;
        self.more_targets = targets.collect();
    }

    /// The project and worktree a run is in. One saved before there were several folders
    /// doesn't say, and was in the first.
    pub fn folder_of<'a>(&'a self, run: &'a AutomationRun) -> (&'a str, Option<&'a str>) {
        match &run.project_id {
            Some(project_id) => (project_id, run.worktree_id.as_deref()),
            None => (&self.project_id, self.worktree_id.as_deref()),
        }
    }

    /// The folder of a run, with the thread kept there if it still runs in it.
    pub fn target_of(&self, run: &AutomationRun) -> AutomationTarget {
        let (project_id, worktree_id) = self.folder_of(run);
        let mut targets = self.targets().into_iter();
        let kept =
            targets.find(|t| t.project_id == project_id && t.worktree_id.as_deref() == worktree_id);
        kept.unwrap_or_else(|| AutomationTarget {
            project_id: project_id.to_string(),
            worktree_id: worktree_id.map(str::to_string),
            thread_id: None,
        })
    }
}

fn default_paused() -> bool {
    true
}

/// Which ended runs the user is notified of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutomationNotify {
    All,
    Failures,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunTrigger {
    Schedule,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Running,
    Completed,
    Failed,
    Stopped,
    /// Its time passed while nothing could run it.
    Missed,
    Skipped,
}

/// One run of an automation, or one that did not happen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRun {
    pub id: String,
    pub trigger: RunTrigger,
    pub status: RunStatus,
    pub scheduled_at: Option<i64>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub thread_id: Option<String>,
    /// The folder it is in; absent in runs saved before there were several, see `folder_of`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_id: Option<String>,
    /// Of a step: the head's run it follows. Absent in a head's or a lone one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_run_id: Option<String>,
    /// What the agent answered (clipped), or why it failed or did not run.
    pub detail: Option<String>,
}

/// What the user sets of an automation.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationInput {
    pub name: String,
    pub prompt: String,
    pub cron: String,
    pub timezone: String,
    pub project_id: String,
    pub worktree_id: Option<String>,
    pub reuse_thread: bool,
    #[serde(default)]
    pub branch: AutomationBranch,
    pub thread_id: Option<String>,
    #[serde(default)]
    pub more_targets: Vec<AutomationTarget>,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
    pub notify: AutomationNotify,
    /// A draft, unless it says otherwise. Counts only on create, see `Automation::paused`.
    #[serde(default = "default_paused")]
    pub paused: bool,
    /// The built-in template a new one was made from.
    #[serde(default)]
    pub template: Option<String>,
    /// What runs after a new one. Counts only on create: a saved one's are set apart.
    #[serde(default)]
    pub links: Vec<String>,
}

impl AutomationInput {
    /// As `Automation::targets`.
    pub fn targets(&self) -> Vec<AutomationTarget> {
        let first = AutomationTarget {
            project_id: self.project_id.clone(),
            worktree_id: self.worktree_id.clone(),
            thread_id: self.thread_id.clone(),
        };
        std::iter::once(first)
            .chain(self.more_targets.iter().cloned())
            .collect()
    }

    pub fn set_targets(&mut self, targets: Vec<AutomationTarget>) {
        let mut targets = targets.into_iter();
        let Some(first) = targets.next() else { return };
        self.project_id = first.project_id;
        self.worktree_id = first.worktree_id;
        self.thread_id = first.thread_id;
        self.more_targets = targets.collect();
    }
}

/// What Rust does with automations on its own, which no request of the webview is behind.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AutomationEvent {
    /// A run started, got its thread, ended or did not happen, or a removal made it a draft.
    Changed { automation: Box<Automation> },
    /// Removed with their project.
    Removed { ids: Vec<String> },
    /// A bot made a worktree.
    WorktreeAdded { worktree: Worktree },
    /// Rust changed a bot, or made it.
    BotChanged { bot: Box<Bot> },
    /// A run's thread exists and has its user message saved.
    #[serde(rename_all = "camelCase")]
    TurnStarted {
        /// None for a turn a bot started.
        automation_id: Option<String>,
        /// The one made for the run, which the webview doesn't have yet.
        worktree: Option<Worktree>,
        thread: ThreadSummary,
        messages: Vec<Message>,
    },
    #[serde(rename_all = "camelCase")]
    Turn { thread_id: String, event: TurnEvent },
    /// `thread` is `None` and `messages` empty when the turn could not be saved.
    #[serde(rename_all = "camelCase")]
    TurnEnded {
        automation_id: Option<String>,
        thread: Option<ThreadSummary>,
        thread_id: String,
        messages: Vec<Message>,
        completed: bool,
        /// The next step of a workflow starts in the thread: it is still at work.
        continues: bool,
    },
}

/// How an MCP server knows the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum McpSignIn {
    /// An API key or access token, pasted.
    Key,
    /// Google's sign-in in the browser.
    Google,
    /// It asks for nothing.
    None,
}

/// An MCP server the agents can use, or one the app knows and is not connected.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    /// What a message names it by, after `@`.
    pub id: String,
    pub name: String,
    pub url: String,
    pub sign_in: McpSignIn,
    /// The user added it.
    pub custom: bool,
    pub state: ConnectionState,
    /// Why it can't be reached.
    pub detail: Option<String>,
}

/// How a sign-in with Google ended.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSignInResult {
    pub outcome: LoginOutcome,
    pub server: McpServer,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServers {
    pub servers: Vec<McpServer>,
    /// The user already gave the OAuth client that Google's sign-in needs.
    pub google_client: bool,
}

/// How a run of a custom action ended, unless it failed.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionEnd {
    Finished,
    Stopped,
}

/// The local user. Persisted in `profile.json`; the GitHub token lives in the Keychain, never here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(default = "default_name")]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub github_login: Option<String>,
}

fn default_name() -> String {
    crate::services::profile::DEFAULT_NAME.to_string()
}

impl Default for Profile {
    fn default() -> Self {
        Profile {
            name: default_name(),
            email: String::new(),
            github_login: None,
        }
    }
}

/// A thread without its messages, for the sidebar.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub worktree_id: Option<String>,
    pub automation_id: Option<String>,
    pub bot_id: Option<String>,
    pub message_count: usize,
    pub model: Option<String>,
    pub turn_model: Option<String>,
    pub effort: Option<String>,
    pub permission: Option<Permission>,
}

impl From<&Thread> for ThreadSummary {
    fn from(t: &Thread) -> Self {
        ThreadSummary {
            id: t.id.clone(),
            project_id: t.project_id.clone(),
            title: t.title.clone(),
            created_at: t.created_at,
            updated_at: t.updated_at,
            worktree_id: t.worktree_id.clone(),
            automation_id: t.automation_id.clone(),
            bot_id: t.bot_id.clone(),
            message_count: t.messages.len(),
            model: t.model.clone(),
            turn_model: t.turn_model.clone(),
            effort: t.effort.clone(),
            permission: t.permission,
        }
    }
}

/// A file attached to the message being written, held in Rust until it is sent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    pub id: String,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkKind {
    Pull,
    Issue,
    Commit,
    Repo,
}

/// What the hover card shows for a link. Only the fields its kind has are set.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    pub kind: LinkKind,
    /// `owner/name`.
    pub repo: String,
    /// Pull request or issue number.
    pub number: Option<u64>,
    /// Short commit hash.
    pub sha: Option<String>,
    pub title: String,
    pub description: Option<String>,
    /// `open`, `closed`, `merged` or `draft`.
    pub state: Option<String>,
    pub author: Option<String>,
    /// ISO 8601.
    pub updated_at: Option<String>,
    pub head: Option<String>,
    pub base: Option<String>,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub changed_files: Option<u64>,
}

/// Who holds the folder's `origin`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Forge {
    Github,
    Gitlab,
}

/// A pull request opened from a branch, as the overview lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// `open`, `closed`, `merged` or `draft`.
    pub state: String,
    /// The checks of its last commit. `None` when there are none or they can't be read.
    pub checks: Option<ChecksState>,
    /// Whether an open one can be merged. `None` for the other states, when signed out and
    /// when it can't be read.
    pub merge: Option<Mergeability>,
    /// What was written on it. `None` when signed out and when it can't be read.
    pub messages: Option<MessageCount>,
    /// Its last commit.
    pub head_sha: Option<String>,
    /// It has something the checkout lacks: someone else pushed. Only told of listed open and draft
    /// ones.
    pub newer: bool,
}

/// How many messages a pull request has.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageCount {
    pub total: u32,
    /// Code conversations nobody resolved yet.
    pub unresolved: u32,
}

/// A pull request read on its own: what the dialog shows and changes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestDetails {
    #[serde(flatten)]
    pub pull: PullRequest,
    /// Markdown, empty without a description.
    pub body: String,
    pub author: String,
    pub author_avatar: Option<String>,
    pub author_role: Option<AuthorRole>,
    /// ISO 8601.
    pub created_at: String,
    pub head: String,
    pub base: String,
    pub commits: u32,
    pub files: u32,
    pub additions: u32,
    pub deletions: u32,
    pub reviewers: Vec<Reviewer>,
    pub assignees: Vec<String>,
    pub labels: Vec<Label>,
    /// Signed in, so changes can be asked for. GitHub still decides.
    pub can_edit: bool,
}

/// A commit of a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullCommit {
    pub sha: String,
    /// The first line of its message.
    pub title: String,
    pub author: String,
    /// `None` when its author has no GitHub account.
    pub avatar: Option<String>,
    /// ISO 8601.
    pub committed_at: String,
    pub url: String,
}

/// What someone is to the repository they write on; nothing for everyone else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthorRole {
    Owner,
    Member,
    Collaborator,
    Contributor,
}

/// Someone who reviewed a pull request or was asked to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    pub name: String,
    pub team: bool,
    pub state: ReviewState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    /// Asked, and not answered yet.
    Requested,
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub name: String,
    /// Six hex digits, as GitHub gives them.
    pub color: String,
}

/// What a pull request's fields can be set to.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestOptions {
    /// Who can review it or be assigned.
    pub people: Vec<String>,
    pub labels: Vec<Label>,
    /// The branches it can merge into.
    pub branches: Vec<String>,
}

/// New text for a pull request; what is unset stays as it is.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullEdit {
    pub title: Option<String>,
    pub body: Option<String>,
    pub base: Option<String>,
}

/// A field that holds a list, changed one name at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullField {
    Reviewer,
    Assignee,
    Label,
}

/// Everything written on a pull request, oldest first.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub items: Vec<ConversationItem>,
    /// There is more than what was read.
    pub truncated: bool,
}

/// A comment, a review's summary, or a thread on a piece of code with its replies.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationItem {
    /// The forge's id: the thread's, else the comment's.
    pub id: String,
    /// What a review's summary came with.
    pub verdict: Option<ReviewState>,
    /// Set for a thread on some code.
    pub code: Option<CommentedCode>,
    pub resolved: bool,
    pub can_resolve: bool,
    /// A reply can be written under it.
    pub replies: bool,
    /// Counts as unresolved until it is resolved.
    pub resolvable: bool,
    /// Never empty.
    pub messages: Vec<PullMessage>,
}

/// The code a thread is about.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentedCode {
    /// From the repository's root.
    pub path: String,
    /// The same file from the project's folder; `None` when it is outside.
    pub local_path: Option<String>,
    /// Both unset for a comment on a whole file.
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    /// The lines are old-file numbers of removed code.
    pub removed: bool,
    /// The code changed since.
    pub outdated: bool,
    /// The diff down to the commented lines, which are its last.
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullMessage {
    pub id: String,
    pub author: String,
    pub avatar: Option<String>,
    pub role: Option<AuthorRole>,
    pub bot: bool,
    /// Written by who opened the pull request.
    pub by_author: bool,
    /// ISO 8601.
    pub created_at: String,
    pub edited: bool,
    /// Markdown.
    pub body: String,
    pub url: String,
}

/// What GitHub says about merging an open pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mergeability {
    pub state: MergeState,
    /// The ways the repository allows, never empty.
    pub methods: Vec<MergeMethod>,
    pub base: String,
    /// The commit this was said about; merging asks for it, so nothing newer slips in.
    pub head_sha: String,
    /// Why it is blocked, when the forge says.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeState {
    Ready,
    /// It can be merged, but checks that aren't required failed or still run.
    Unstable,
    /// A required review or check is missing.
    Blocked,
    /// The base has to be merged into the branch first.
    Behind,
    Conflicts,
    /// GitHub is still working it out.
    Checking,
}

/// Named as GitHub's API does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// What a pull request from a branch would start from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestPlan {
    /// Why one can't be opened; `None` when it can.
    pub blocker: Option<String>,
    /// The last commit's subject.
    pub title: String,
    /// The default branch.
    pub base: String,
    /// The branch has to be pushed first.
    pub needs_push: bool,
}

/// What a pull request would carry. Only commits count, not uncommitted work.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchChanges {
    pub commits: u32,
    pub files: u32,
    pub additions: u32,
    pub deletions: u32,
}

/// What the user wrote for a new pull request.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewPullRequest {
    pub title: String,
    pub body: String,
    pub base: String,
    pub draft: bool,
    #[serde(default)]
    pub reviewers: Vec<String>,
    #[serde(default)]
    pub assignees: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
}

/// A pull request's checks rolled up into one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChecksState {
    Failed,
    Running,
    Passed,
}

/// A change of a pull request's state.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullAction {
    Ready,
    Draft,
    Close,
    Reopen,
}

/// What can be done to a workflow run. The ids are the run's, but for the one job run again.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunAction {
    Rerun { id: u64 },
    RerunFailed { id: u64 },
    RerunJob { id: u64 },
    /// GitHub can't pause one, nor stop only one of its jobs.
    Stop { id: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Queued,
    Running,
    Passed,
    Failed,
    Cancelled,
    Skipped,
    /// Waits for someone to act on it.
    Manual,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStep {
    pub name: String,
    pub status: JobStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineJob {
    pub id: String,
    pub name: String,
    pub status: JobStatus,
    /// The job's page at whoever ran it.
    pub url: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub steps: Vec<PipelineStep>,
    /// What a third-party check says about itself, in markdown.
    pub summary: Option<String>,
    /// Set when this job can run again.
    pub rerun_id: Option<u64>,
}

/// One workflow run, or the third-party checks.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineGroup {
    pub id: String,
    pub name: String,
    /// Which run of its workflow it is, as GitHub counts them.
    pub number: Option<u64>,
    pub url: Option<String>,
    pub run_id: Option<u64>,
    pub can_rerun: bool,
    /// Columns of jobs; a job only needs jobs of earlier columns.
    pub stages: Vec<Vec<PipelineJob>>,
}

/// Everything that ran for one commit of a pull request.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineRun {
    #[serde(flatten)]
    pub commit: PullCommit,
    /// Who set it off.
    pub by: String,
    pub by_avatar: Option<String>,
    /// ISO 8601.
    pub created_at: Option<String>,
    /// It ran on the pull request's last commit.
    pub latest: bool,
    /// Its jobs, without their steps and summaries.
    pub groups: Vec<PipelineGroup>,
}

/// Which agent CLI runs a model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    Claude,
    #[serde(rename = "openai")]
    OpenAi,
    Cursor,
}

impl Provider {
    /// What the ids of its models start with in the app: its name in JSON and a colon. Claude's
    /// have none.
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Claude => "",
            Self::OpenAi => "openai:",
            Self::Cursor => "cursor:",
        }
    }

    /// Whose model `id` is. `None` when a plain word before its first colon names no provider:
    /// another version of the app saved it, for one this version does not know. Claude's own ids
    /// may have a colon too, but never after a plain word (`us.anthropic.claude-opus-4-1-v1:0`).
    pub fn of_model(id: &str) -> Option<Self> {
        match id.split_once(':') {
            Some((name, _)) if name.bytes().all(|b| b.is_ascii_lowercase()) => {
                serde_json::from_value(name.into()).ok()
            }
            _ => Some(Self::Claude),
        }
    }
}

/// The tokens a model used: read, cached and written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    /// The full model id the agent reports, not the alias a thread is set to.
    pub model: String,
    pub provider: Provider,
    pub tokens: u64,
}

/// What every turn of the app used, and when the first and the last of them ended (ms).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub since: i64,
    pub until: i64,
    pub models: Vec<ModelUsage>,
}

/// Which of the subscription's limits a `PlanLimit` is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlanLimitKind {
    /// The current session, of a few hours.
    Session,
    /// The week, all models.
    Weekly,
    /// The week for one model, named by `PlanLimit.model`.
    WeeklyModel,
    /// Another number of days, all models.
    Days(u64),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanLimit {
    pub kind: PlanLimitKind,
    /// The model's name, for `weeklyModel` only.
    pub model: Option<String>,
    /// Used, 0 to 100.
    pub percent: f64,
    /// When it starts over, in ISO 8601.
    pub resets_at: Option<String>,
}

/// A model's part of this week's use on this machine.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelShare {
    pub model: String,
    /// 0 to 100.
    pub share: f64,
}

/// What a provider's CLI says about the subscription's limits.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanUsage {
    pub plan: Option<String>,
    /// Empty for an account without plan limits, such as an API key.
    pub limits: Vec<PlanLimit>,
    pub models: Vec<ModelShare>,
}

/// Where a skill was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    /// The home folder's skills.
    Global,
    /// The thread's folder (project or worktree).
    Project,
    /// The provider's CLI ships it: it has no file.
    Builtin,
}

/// A skill the agent CLI can run, offered when the composer starts a `/` token.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub scope: SkillScope,
    /// One line, truncated; empty when the skill has none.
    pub description: String,
}

/// A font family installed on this machine, as CSS names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFamily {
    pub name: String,
    pub monospace: bool,
}

/// A model the picker offers. `id` is the alias the agent CLI accepts.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    /// What the CLI says about it, `None` when it says nothing.
    pub description: Option<String>,
    pub provider: Provider,
    /// The effort levels it takes: `None` when unknown, empty when it takes none.
    pub efforts: Option<Vec<String>>,
    /// An older model: off until switched on in Settings.
    pub overflow: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderState {
    Connected,
    LoggedOut,
    NotInstalled,
}

/// Whether a provider's CLI can be used, and as whom. What its CLI doesn't say is `None`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub state: ProviderState,
    /// There is a sign-in to end. Not so when it works without one, like the user's own model provider.
    pub signed_in: bool,
    /// Who is signed in, e.g. an email.
    pub account: Option<String>,
    /// Subscription plan as the CLI reports it, e.g. "pro".
    pub plan: Option<String>,
    /// Why it can't be used, when the state alone doesn't tell.
    pub detail: Option<String>,
}

impl From<ProviderState> for ProviderStatus {
    fn from(state: ProviderState) -> Self {
        Self {
            state,
            signed_in: state == ProviderState::Connected,
            account: None,
            plan: None,
            detail: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub projects: Vec<Project>,
    pub worktrees: Vec<Worktree>,
    pub threads: Vec<ThreadSummary>,
}

// ---------- Git ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOverview {
    /// `None` when HEAD is detached.
    pub branch: Option<String>,
    pub branches: Vec<String>,
    pub head_short: Option<String>,
    /// Origin's default branch, else `main` or `master`. Prefills the rebase target.
    pub default_branch: Option<String>,
    /// Commits on HEAD that are not pushed yet (see `git::ahead_count`).
    pub ahead: u32,
    /// Whether the checked-out branch tracks a remote branch.
    pub has_upstream: bool,
    /// Whose pull requests `origin` has; `None` for any other remote.
    pub forge: Option<Forge>,
}

/// Everything the app shows about a checkout, read in one go.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSnapshot {
    pub overview: GitOverview,
    /// Staged and unstaged changes to tracked files.
    pub working: Vec<FileDiff>,
    /// Those plus the branch's own commits; `None` when it has none, so it is the same list.
    pub branch: Option<Vec<FileDiff>>,
    /// Files git does not track yet. They belong to both lists.
    pub untracked: Vec<FileDiff>,
    /// The merge or rebase git was left halfway through in this checkout.
    pub operation: Option<GitOperation>,
    /// The default branch, when HEAD's commits conflict with what was last fetched of it.
    pub conflicts_with: Option<String>,
    /// Rebased or amended after it was pushed, so a plain push would be refused.
    pub rewritten: bool,
    /// Commits of `origin/<branch>` that HEAD lacks, as last fetched.
    pub behind: u32,
}

/// What git stops halfway on conflicts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GitOperation {
    Merge,
    Rebase,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKind {
    Context,
    Add,
    Remove,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    /// What git says the lines are in, such as a function's first line. Often empty.
    pub section: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    /// Path relative to the project root (the new path for renames).
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileChangeStatus,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
    /// Lines were dropped because the file diff is too large to render.
    pub truncated: bool,
    pub hunks: Vec<DiffHunk>,
}

// ---------- Files ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    /// Path relative to the project root, `/`-separated.
    pub path: String,
    pub is_dir: bool,
}

// ---------- Search ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMatch {
    pub path: String,
    pub name: String,
    /// Char indexes into `path` that matched the query, for highlighting.
    pub positions: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMatch {
    pub path: String,
    /// 1-based line number.
    pub line: u32,
    /// Char index of the match in the original line.
    pub col: u32,
    /// The line, trimmed and clipped around the match.
    pub text: String,
}

/// A place go to definition may open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    /// Path relative to the project root, `/`-separated.
    pub path: String,
    /// 1-based line number.
    pub line: u32,
    /// That line, trimmed and clipped.
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub binary: bool,
    pub truncated: bool,
}

/// What the composer and the chat show for an attached file, read from disk by id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AttachmentPreview {
    /// A data URL of the image.
    #[serde(rename_all = "camelCase")]
    Image { data_url: String },
    /// The first lines of a text file.
    Text { excerpt: String },
    /// Anything else: the card shows a file type icon.
    Other,
    /// The copy is gone from disk.
    Missing,
}
