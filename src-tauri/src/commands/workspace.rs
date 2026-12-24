use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::{automations, blocking};
use crate::error::{AppError, AppResult};
use crate::models::{
    AttachmentInfo, AttachmentPreview, Bot, BotProject, Message, MessageRole, Project, Provider,
    Thread, ThreadSummary, TurnEvent, Workspace, Worktree,
};
use crate::project_watch;
use crate::services::agent::{Agent, AgentProvider, AgentReply, AgentRequest};
use crate::services::attachments::{infos, prompt_suffix, AttachmentStore, MAX_FILES};
use crate::services::bot_server::{Caller, Grant};
use crate::services::bots::{self, Bots, Visit, ORCHESTRATOR};
use crate::services::builtin_skills::{BuiltinSkill, BuiltinSkills};
use crate::services::comments::{self, CommentInput};
use crate::services::connector::ConnectionState;
use crate::services::custom_actions::{RunningActions, STOP_LIMIT};
use crate::services::git;
use crate::services::mcp::{self, Mcp};
use crate::services::model_catalog::is_known_effort;
use crate::services::parallel::{self, RunLog};
use crate::services::process::Pause;
use crate::services::provider::{McpTarget, Permission, Providers};
use crate::services::references::{self, ReferenceInput};
use crate::services::skills;
use crate::services::turns::{run_key, Turn, TurnRegistry};
use crate::services::workspace::{new_message, WorkspaceStore, MAX_PROMPT_LEN};
use crate::state::{WorkspaceState, WorktreesDir};

/// How long a pause is waited for, before it is given up.
const PAUSE_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// What the user sends: the text, how the agent should run it, the files attached and
/// the code selected.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub thread_id: String,
    pub text: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
    pub attachment_ids: Vec<String>,
    #[serde(default)]
    pub references: Vec<ReferenceInput>,
    #[serde(default)]
    pub comments: Vec<CommentInput>,
    /// The bot that wrote the text. Never read from the webview, so it can't claim either way.
    #[serde(skip)]
    pub written_by: Option<String>,
    /// The orchestrator is waiting for how this turn's work ends.
    #[serde(skip)]
    pub onward: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessageResult {
    pub thread: ThreadSummary,
    /// The messages added by this call: the user's, then the agent's.
    pub messages: Vec<Message>,
    /// The agent ended the turn itself: it was not stopped and did not fail.
    pub completed: bool,
}

#[tauri::command]
pub async fn get_workspace(workspace: State<'_, WorkspaceState>) -> AppResult<Workspace> {
    Ok(workspace.lock()?.snapshot())
}

/// Shows the native folder picker in Rust, so the webview never hands us a path.
/// Returns `None` when the user cancels.
#[tauri::command]
pub async fn open_project(
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Option<Project>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Open Project")
            .blocking_pick_folder()
    })
    .await
    .map_err(AppError::internal)?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::InvalidInput("Pick a folder on this Mac".into()))?;
    workspace.lock()?.add_project(&path).map(Some)
}

#[tauri::command]
pub async fn remove_project(
    project_id: String,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    actions: State<'_, Arc<RunningActions>>,
    turns: State<'_, TurnRegistry>,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<()> {
    stop_agents(&turns, workspace.lock()?.threads_in(&project_id));
    let mut roots: Vec<String> = workspace
        .lock()?
        .snapshot()
        .worktrees
        .into_iter()
        .filter(|w| w.project_id == project_id)
        .map(|w| w.id)
        .collect();
    roots.push(project_id.clone());
    stop_actions(&actions, roots).await?;
    workspace.lock()?.remove_project(&project_id)?;
    automations::forget_project(&app, &project_id);
    // The project is gone, so a failure here is only logged.
    if let Err(e) = bots.store.forget_project(&project_id) {
        log::error!("could not forget the bots of a removed project: {e}");
    }
    if let Err(e) = bots.activity.forget_project(&project_id) {
        log::error!("could not forget the activity of a removed project: {e}");
    }
    Ok(())
}

/// Stops the agents of threads that are going away.
fn stop_agents(turns: &TurnRegistry, threads: Vec<String>) {
    for id in threads {
        turns.stop_thread(&id);
    }
}

/// Stops the custom actions running in folders that are going away.
async fn stop_actions(actions: &Arc<RunningActions>, roots: Vec<String>) -> AppResult<()> {
    let actions = actions.clone();
    blocking(move || {
        actions.stop_roots(&roots, STOP_LIMIT);
        Ok(())
    })
    .await
}

/// The thread works on whatever branch its folder (project or worktree) has checked out.
/// What a new thread starts with when it takes over a message queued in another.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Takeover {
    pub from_thread_id: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
}

#[tauri::command]
pub async fn create_thread(
    project_id: String,
    worktree_id: Option<String>,
    takeover: Option<Takeover>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ThreadSummary> {
    let mut store = workspace.lock()?;
    let worktree_id = worktree_id.as_deref();
    let Some(from) = takeover else {
        return store.create_thread(&project_id, worktree_id);
    };
    // Only what the other thread could send: a model that left the list is still its own.
    check_model(&providers, &from.model, store.thread(&from.from_thread_id)?)?;
    check_effort(&from.effort)?;
    store.create_thread_as(
        &project_id,
        worktree_id,
        &from.model,
        &from.effort,
        from.permission,
    )
}

/// Renames a branch. Returns the new name.
#[tauri::command]
pub async fn rename_branch(
    project_id: String,
    from: String,
    to: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<String> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::rename_branch(&root, &from, &to)).await
}

/// Deletes a branch. Fails with `needsForce` when git says the
/// branch has unmerged commits and `force` is off.
#[tauri::command]
pub async fn delete_branch(
    project_id: String,
    branch: String,
    force: bool,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::delete_branch(&root, &branch, force)).await
}

/// Adds a worktree for `name` (a branch) under `~/.tiny-coder/worktrees`.
#[tauri::command]
pub async fn create_worktree(
    project_id: String,
    name: String,
    app: AppHandle,
) -> AppResult<Worktree> {
    blocking(move || new_worktree(&app, &project_id, &name)).await
}

/// What `create_worktree` does, for a bot too. Blocking: it may fetch.
pub(crate) fn new_worktree(app: &AppHandle, project_id: &str, name: &str) -> AppResult<Worktree> {
    let workspace = app.state::<WorkspaceState>();
    let root = {
        let store = workspace.lock()?;
        store.project(project_id)?;
        store.project_root(project_id)?
    };
    let dir = app.state::<WorktreesDir>().0.join(project_id);
    let name = git::worktree_branch(name);
    let path = git::add_worktree(&root, &dir, &name)?;
    let added = workspace.lock()?.add_worktree(project_id, &name, &path);
    if let Ok(worktree) = &added {
        // Seen before an agent works there.
        project_watch::nudge(app, &worktree.id);
    }
    added
}

/// Refreshes what a new worktree starts from, so creating it does not wait for the network.
#[tauri::command]
pub async fn prepare_worktree(
    project_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<()> {
    let root = workspace.project_root(&project_id)?;
    blocking(move || git::prepare_worktree(&root)).await
}

/// Fails with `needsForce` when the worktree has uncommitted work and `force` is off.
#[tauri::command]
pub async fn remove_worktree(
    worktree_id: String,
    force: bool,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    actions: State<'_, Arc<RunningActions>>,
    turns: State<'_, TurnRegistry>,
) -> AppResult<()> {
    let (root, path) = {
        let store = workspace.lock()?;
        let worktree = store.worktree(&worktree_id)?;
        (
            store.project_root(&worktree.project_id)?,
            PathBuf::from(&worktree.path),
        )
    };
    // One still at work would write into the folder while it goes away.
    stop_agents(&turns, workspace.lock()?.threads_in(&worktree_id));
    stop_actions(&actions, vec![worktree_id.clone()]).await?;
    blocking(move || git::remove_worktree(&root, &path, force)).await?;
    workspace.lock()?.forget_worktree(&worktree_id)?;
    automations::forget_worktree(&app, &worktree_id);
    Ok(())
}

#[tauri::command]
pub async fn rename_thread(
    thread_id: String,
    title: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.rename_thread(&thread_id, &title)
}

#[tauri::command]
pub async fn delete_thread(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
    turns: State<'_, TurnRegistry>,
) -> AppResult<()> {
    turns.stop_thread(&thread_id);
    workspace.lock()?.delete_thread(&thread_id)
}

#[tauri::command]
pub async fn get_thread_messages(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<Vec<Message>> {
    Ok(workspace.lock()?.thread(&thread_id)?.messages.clone())
}

#[tauri::command]
pub async fn set_thread_model(
    thread_id: String,
    model: String,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<ThreadSummary> {
    let mut store = workspace.lock()?;
    check_model(&providers, &model, store.thread(&thread_id)?)?;
    store.set_thread_model(&thread_id, &model)
}

#[tauri::command]
pub async fn set_thread_effort(
    thread_id: String,
    effort: String,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    check_effort(&effort)?;
    workspace.lock()?.set_thread_effort(&thread_id, &effort)
}

#[tauri::command]
pub async fn set_thread_permission(
    thread_id: String,
    permission: Permission,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<ThreadSummary> {
    workspace.lock()?.set_thread_permission(&thread_id, permission)
}

/// The text of a message as it is sent.
pub(crate) fn check_message(text: &str) -> AppResult<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(AppError::InvalidInput("Write a message first".into()));
    }
    if text.len() > MAX_PROMPT_LEN {
        return Err(AppError::InvalidInput("That message is too long".into()));
    }
    Ok(text.to_string())
}

pub(crate) fn check_effort(effort: &str) -> AppResult<()> {
    if is_known_effort(effort) {
        Ok(())
    } else {
        Err(AppError::InvalidInput("Unknown effort level".into()))
    }
}

/// The provider that runs `model`, if this thread may use it.
fn check_model(providers: &Providers, model: &str, thread: &Thread) -> AppResult<Provider> {
    providers.check_model(
        model,
        &[thread.model.as_deref(), thread.turn_model.as_deref()],
    )
}

/// Whether another provider ran the thread's last turn. Its session is of no use to `provider`:
/// only the one that made it has it.
fn ran_elsewhere(thread: &Thread, provider: Provider) -> bool {
    let last = thread.turn_model.as_deref();
    last.is_some_and(|last| Provider::of_model(last) != Some(provider))
}

/// Shows the native file picker in Rust and copies the picks into the attachments
/// folder, so the webview only ever sees ids. At most `limit` files; empty when cancelled.
#[tauri::command]
pub async fn pick_attachments(
    limit: usize,
    app: AppHandle,
    attachments: State<'_, Arc<AttachmentStore>>,
) -> AppResult<Vec<AttachmentInfo>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Add context")
            .blocking_pick_files()
    })
    .await
    .map_err(AppError::internal)?;
    let Some(picked) = picked else {
        return Ok(Vec::new());
    };
    let paths: Vec<PathBuf> = picked
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .take(limit.min(MAX_FILES))
        .collect();
    let store = attachments.inner().clone();
    blocking(move || store.add(&paths)).await
}

/// One run of the agent, with everything it needs copied out of the workspace, so no lock is held
/// while it works.
struct Work {
    agent: Arc<dyn AgentProvider>,
    project: Project,
    cwd: PathBuf,
    thread: Thread,
    /// The user's own text: only it asks for skills, never the code or comments sent with it.
    text: String,
    prompt: String,
    provider: Provider,
    model: String,
    effort: String,
    /// What the agent runs with.
    permission: Permission,
    /// What the thread keeps: a report turn runs with less than it has.
    kept_permission: Permission,
    extra_dirs: Vec<PathBuf>,
    builtins: Vec<BuiltinSkill>,
    mcp: Arc<Mcp>,
    /// The MCP servers the thread's messages name, this one or those before.
    servers: Vec<String>,
    bots: Arc<Bots>,
    /// Whose chat the thread is, if a bot's, as its turns see it.
    bot: Option<Bot>,
    /// The bot that wrote the message.
    written_by: Option<String>,
    onward: bool,
    /// The name of the bot whose answer a report to the orchestrator is.
    answered: Option<String>,
    /// The names of that bot's projects, in their order.
    bot_projects: Vec<String>,
    /// What that bot is told of its projects, with the last event in it.
    news: Option<(String, u64)>,
    /// Its stay in the orchestrator's folder, if it runs there.
    _visit: Option<Visit>,
}

impl Work {
    /// Blocking, for minutes: call it off the async runtime.
    fn run(
        &self,
        cancel: &AtomicBool,
        pause: &Pause,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let typed = bots::typed(&self.text, self.written_by.as_deref());
        let requested = typed.map_or_else(Vec::new, |text| {
            skills::requested(
                text,
                self.provider,
                &self.cwd,
                home.as_deref(),
                &self.builtins,
            )
        });
        // A bot's own servers are there unnamed, in its chat only.
        let own: &[String] = self.bot.as_ref().map_or(&[], |bot| &bot.servers);
        let mut targets = match mcp::supported(self.provider) {
            true => self.mcp.targets(&[self.servers.as_slice(), own].concat()),
            false => Vec::new(),
        };
        let suffix = mcp::prompt_suffix(&self.text, &self.servers, &targets);
        // Kept until the agent is done: its token is good only that long.
        let grant = self.grant();
        let intro = self.bot.as_ref().map_or_else(String::new, |bot| {
            self.intro(bot, &targets, grant.is_some())
        });
        targets.extend(grant.as_ref().map(Grant::target));
        let prompt = format!("{intro}{}{suffix}", self.prompt);
        self.agent.respond(
            AgentRequest {
                project: &self.project,
                cwd: &self.cwd,
                thread: &self.thread,
                prompt: &prompt,
                provider: self.provider,
                model: &self.model,
                effort: &self.effort,
                permission: self.permission,
                extra_dirs: &self.extra_dirs,
                skills: &requested,
                mcp: &targets,
                cancel,
                pause,
            },
            on_event,
        )
    }

    fn intro(&self, bot: &Bot, targets: &[McpTarget], has_tools: bool) -> String {
        let servers = self.mcp.list().servers;
        // One the app no longer knows is left unsaid.
        let known = |id: &&String| servers.iter().any(|s| s.id == **id);
        let own: Vec<(String, Option<String>)> = bot
            .servers
            .iter()
            .filter(known)
            .map(|id| {
                let name = mcp::target_name(id);
                let usable = targets.iter().any(|t| t.name == name);
                (id.clone(), usable.then(|| mcp::tool_prefix(id)))
            })
            .collect();
        let connected: Vec<(String, String)> = servers
            .iter()
            .filter(|s| s.state != ConnectionState::Disconnected)
            .map(|s| (s.id.clone(), s.name.clone()))
            .collect();
        let written_by = self.written_by.as_deref();
        let writer = match written_by {
            _ if bots::is_report(&bot.id, written_by) => bots::Writer::Report {
                answered: self.answered.as_deref(),
                onward: self.onward,
            },
            Some(ORCHESTRATOR) => bots::Writer::Orchestrator,
            _ => bots::Writer::User,
        };
        bots::intro(
            bot,
            &bots::Intro {
                names: &self.bot_projects,
                project: &self.project.name,
                has_tools,
                news: self.news.as_ref().map_or("", |(news, _)| news),
                own: &own,
                connected: &connected,
                writer,
            },
        )
    }

    /// The app's tools, for a turn in a bot's chat. Without them the turn still runs.
    fn grant(&self) -> Option<Grant> {
        let bot = self.bot.as_ref().filter(|_| mcp::supported(self.provider))?;
        let caller = Caller {
            bot_id: bot.id.clone(),
            model: self.model.clone(),
            effort: self.effort.clone(),
            permission: self.permission,
            onward: self.onward,
        };
        let granted = self.bots.server.grant(caller);
        granted
            .map_err(|e| log::error!("a bot's turn has no tools: {e}"))
            .ok()
    }
}

/// Where a thread's agent works: its worktree or else its project's folder. Only the
/// orchestrator's chat has no project, and it runs in a folder of the app's.
fn place_of(
    store: &WorkspaceStore,
    thread: &Thread,
    bot: Option<&Bot>,
    bots: &Bots,
) -> AppResult<(Project, PathBuf)> {
    if thread.project_id.is_empty() && bot.is_some_and(|b| b.id == ORCHESTRATOR) {
        let dir = bots.orchestrator_folder.path.clone();
        let project = Project {
            id: String::new(),
            name: "Tiny Coder".into(),
            path: dir.to_string_lossy().into_owned(),
            added_at: 0,
        };
        return Ok((project, dir));
    }
    let project = store.project(&thread.project_id)?.clone();
    let folder_id = thread.worktree_id.as_deref().unwrap_or(&thread.project_id);
    Ok((project, store.project_root(folder_id)?))
}

/// What an agent holds while it works in the orchestrator's folder, the only place of no project.
fn visit(project: &Project, bots: &Bots) -> AppResult<Option<Visit>> {
    let own = project.id.is_empty();
    own.then(|| bots.orchestrator_folder.enter()).transpose()
}

/// Checks what the user sends and makes of it the message to save and the work to do.
#[allow(clippy::too_many_arguments)]
fn prepare(
    request: SendRequest,
    workspace: &WorkspaceState,
    agent: &Agent,
    attachments: &AttachmentStore,
    providers: &Providers,
    builtins: &BuiltinSkills,
    mcp: &Arc<Mcp>,
    bots: &Arc<Bots>,
) -> AppResult<(Message, Work)> {
    let SendRequest {
        thread_id,
        text,
        model,
        effort,
        permission,
        attachment_ids,
        references: reference_inputs,
        comments: comment_inputs,
        written_by,
        onward,
    } = request;
    let provider = check_model(providers, &model, workspace.lock()?.thread(&thread_id)?)?;
    check_effort(&effort)?;
    let text = check_message(&text)?;

    let code_refs = references::check(&reference_inputs)?;
    let comment_refs = comments::check(&comment_inputs)?;
    let files = attachments.resolve(&attachment_ids)?;
    let extra_dirs = if files.is_empty() {
        Vec::new()
    } else {
        vec![attachments.dir().to_path_buf()]
    };

    // Read before the workspace is locked: the bots are always locked first.
    let bot = bots.store.of_thread(&thread_id);
    let by = written_by.as_deref();
    // A report only tells: it starts no work and opens no server.
    let report = bot.as_ref().is_some_and(|b| bots::is_report(&b.id, by));
    let answered = bot
        .as_ref()
        .filter(|b| report && b.id == ORCHESTRATOR)
        .map(|_| {
            let found = by.and_then(|by| bots.store.get(by).ok());
            found.map_or_else(|| "a bot".into(), |b| b.name)
        });

    let (thread, servers, project, cwd, bot, bot_projects) = {
        let store = workspace.lock()?;
        let bot = bot.map(|bot| bots::as_run(bot, store.projects()));
        // One left behind by a failed forget must not stop the chat.
        let name = |p: &BotProject| {
            let found = store.project(&p.project_id);
            found.map_or_else(|_| "removed".into(), |p| p.name.clone())
        };
        let bot_projects = bot
            .as_ref()
            .map_or_else(Vec::new, |bot| bot.projects.iter().map(name).collect());
        let thread = store.thread(&thread_id)?;
        // A bot's words never open the user's servers.
        let worker = thread.bot_id.is_some() && bot.is_none();
        let mut servers = mcp.named(bots::turn_words(&thread.messages, worker, &text, by));
        let (project, cwd) = place_of(&store, thread, bot.as_ref(), bots)?;
        let mut thread = thread.without_messages();
        if ran_elsewhere(&thread, provider) {
            thread.set_session(None);
        }
        let mut bot = bot;
        if report {
            servers.clear();
            if let Some(bot) = &mut bot {
                bot.servers.clear();
            }
        }
        (thread, servers, project, cwd, bot, bot_projects)
    };
    let visit = visit(&project, bots)?;

    let prompt = format!(
        "{text}{}{}{}",
        references::prompt_suffix(&code_refs, &reference_inputs),
        comments::prompt_suffix(&comment_inputs),
        prompt_suffix(&files)
    );
    let message = Message {
        references: code_refs,
        comments: comment_refs,
        attachments: infos(&files),
        ..bots::written(text.clone(), written_by.clone())
    };
    let work = Work {
        agent: agent.0.clone(),
        project,
        cwd,
        thread,
        text,
        prompt,
        provider,
        model,
        effort,
        permission: match report {
            true => Permission::ReadOnly,
            false => permission,
        },
        kept_permission: permission,
        extra_dirs,
        builtins: builtins.of(provider).list(),
        mcp: mcp.clone(),
        servers,
        bots: bots.clone(),
        bot,
        written_by,
        onward,
        answered,
        bot_projects,
        _visit: visit,
        news: None,
    };
    Ok((message, work))
}

/// A turn whose user message is saved. `run` it off the async runtime, then `finish` it.
pub(crate) struct StartedTurn {
    thread_id: String,
    anchor: String,
    /// The parallel runs the prompt tells the agent about.
    told: Vec<String>,
    /// The thread with the message saved.
    pub(crate) thread: ThreadSummary,
    /// What was saved: a model divider if there is one, then the user's message.
    pub(crate) saved: Vec<Message>,
    work: Work,
}

impl StartedTurn {
    /// Blocking, for minutes: call it off the async runtime.
    pub(crate) fn run(
        &self,
        cancel: &AtomicBool,
        pause: &Pause,
        on_event: &mut dyn FnMut(TurnEvent),
    ) -> AppResult<AgentReply> {
        self.work.run(cancel, pause, on_event)
    }

    /// Saves what the agent did.
    pub(crate) fn finish(
        self,
        workspace: &WorkspaceState,
        reply: AgentReply,
    ) -> AppResult<SendMessageResult> {
        // It reached the agent, so the bot was told.
        if let (Some(bot), Some((_, last)), Some(_)) =
            (&self.work.bot, &self.work.news, &reply.session)
        {
            if let Err(e) = self.work.bots.store.saw(&bot.id, *last) {
                log::error!("could not note what a bot was told: {e}");
            }
        }
        let (thread, kept) = workspace.lock()?.finish_turn(
            &self.thread_id,
            &self.anchor,
            reply.messages.clone(),
            &self.work.model,
            &self.work.effort,
            self.work.kept_permission,
            reply.session,
            &self.told,
        )?;
        let mut messages = Vec::new();
        if kept {
            messages = self.saved;
            messages.extend(reply.messages);
        }
        Ok(SendMessageResult {
            thread,
            messages,
            completed: reply.completed,
        })
    }
}

/// The first part of a turn, the same for what the user sends and what an automation does:
/// checks the request, registers the turn with `begin` and saves the user's message. The
/// returned `Turn` is kept until the reply is saved.
// Every argument between the request and `begin` is managed state.
#[allow(clippy::too_many_arguments)]
pub(crate) fn start_turn<'t>(
    request: SendRequest,
    workspace: &WorkspaceState,
    agent: &Agent,
    attachments: &AttachmentStore,
    providers: &Providers,
    builtins: &BuiltinSkills,
    mcp: &Arc<Mcp>,
    bots: &Arc<Bots>,
    begin: impl FnOnce(&str) -> Turn<'t>,
) -> AppResult<(Turn<'t>, StartedTurn)> {
    let thread_id = request.thread_id.clone();
    let (user_message, mut work) = prepare(
        request,
        workspace,
        agent,
        attachments,
        providers,
        builtins,
        mcp,
        bots,
    )?;
    let anchor = user_message.id.clone();
    // Registered before the message is saved, so a stop from now on reaches this turn, and
    // until the reply is.
    let turn = begin(&thread_id);
    // Not in `prepare`: a parallel run is not told, nor moves what the bot has seen.
    if let Some(bot) = &work.bot {
        let projects = bot.projects.iter();
        let mut events: Vec<_> = projects
            .flat_map(|p| bots.activity.since(&p.project_id, bot.seen))
            .collect();
        events.sort_by_key(|e| e.id);
        work.news = bots::news(events);
    }
    // A thread that last ran with another model shows a divider before this message.
    let mut saved = Vec::new();
    let last = work.thread.turn_model.as_deref();
    if last.is_some_and(|last| last != work.model) {
        let name = providers.of(work.provider).catalog.name(&work.model);
        saved.push(Message {
            model: Some(work.model.clone()),
            ..new_message(MessageRole::Model, name)
        });
    }
    saved.push(user_message);
    let (summary, told) = {
        let mut store = workspace.lock()?;
        let thread = store.thread(&thread_id)?;
        let untold = thread.untold.clone();
        work.prompt
            .push_str(&parallel::reports(&thread.messages, &untold));
        let summary = store.append_messages(
            &thread_id,
            saved.clone(),
            &work.model,
            &work.effort,
            work.kept_permission,
            None,
        )?;
        (summary, untold)
    };
    let started = StartedTurn {
        thread_id,
        anchor,
        told,
        thread: summary,
        saved,
        work,
    };
    Ok((turn, started))
}

/// Runs one turn. The user's message is saved before the agent starts; the reply
/// text arrives on `on_event` while it is written, and the saved messages come back
/// when the turn ends.
#[tauri::command]
// Every argument past the request is injected state.
#[allow(clippy::too_many_arguments)]
pub async fn send_message(
    request: SendRequest,
    on_event: Channel<TurnEvent>,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
    attachments: State<'_, Arc<AttachmentStore>>,
    turns: State<'_, TurnRegistry>,
    providers: State<'_, Arc<Providers>>,
    builtins: State<'_, Arc<BuiltinSkills>>,
    mcp: State<'_, Arc<Mcp>>,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<SendMessageResult> {
    let (turn, started) = start_turn(
        request,
        &workspace,
        &agent,
        &attachments,
        &providers,
        &builtins,
        &mcp,
        &bots,
        |thread_id| turns.begin(thread_id),
    )?;
    let (cancel, pause) = (turn.cancel.clone(), turn.pause.clone());
    let thread = started.thread.clone();
    let result = blocking(move || {
        // A closed channel only means nobody is watching; the turn still finishes.
        let reply = started.run(&cancel, &pause, &mut |event| {
            let _ = on_event.send(event);
        })?;
        Ok((started, reply))
    })
    .await
    .and_then(|(started, reply)| started.finish(&workspace, reply));
    let stopped = turn.cancel.load(Ordering::SeqCst);
    let end = result.as_ref().map(|r| (r.messages.as_slice(), r.completed));
    project_watch::turn_ended(&app, &thread, end, stopped);
    result
}

/// Runs a message next to the thread's turn, with an agent and a conversation of its own, told as
/// a sub-agent of the thread (`services::parallel`). `run_id` names it from the start, to stop it
/// and to tell its messages apart.
#[tauri::command]
// Every argument past the request and the id is injected state.
#[allow(clippy::too_many_arguments)]
pub async fn run_parallel(
    request: SendRequest,
    run_id: String,
    on_event: Channel<TurnEvent>,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
    attachments: State<'_, Arc<AttachmentStore>>,
    turns: State<'_, TurnRegistry>,
    providers: State<'_, Arc<Providers>>,
    builtins: State<'_, Arc<BuiltinSkills>>,
    mcp: State<'_, Arc<Mcp>>,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<SendMessageResult> {
    parallel::check_run_id(&run_id)?;
    let thread_id = request.thread_id.clone();
    let (mut user_message, mut work) = prepare(
        request,
        &workspace,
        &agent,
        &attachments,
        &providers,
        &builtins,
        &mcp,
        &bots,
    )?;
    user_message.run = Some(run_id.clone());
    // The conversation is the main agent's, which may be writing in it right now.
    work.thread.set_session(None);
    let turn = {
        let mut store = workspace.lock()?;
        let messages = &store.thread(&thread_id)?.messages;
        if messages.iter().any(|m| m.run.as_ref() == Some(&run_id)) {
            return Err(AppError::InvalidInput("That run already exists".into()));
        }
        let working = parallel::working_on(messages, turns.is_running(&thread_id), |run| {
            turns.is_running(&run_key(&thread_id, run))
        });
        work.prompt
            .insert_str(0, &parallel::background(messages, &working));
        let turn = turns.begin(&run_key(&thread_id, &run_id));
        store.start_run(&thread_id, user_message.clone())?;
        turn
    };
    let (cancel, pause) = (turn.cancel.clone(), turn.pause.clone());
    let run = run_id.clone();
    let ran = blocking(move || {
        let mut send = |event| {
            let _ = on_event.send(event);
        };
        let mut log = RunLog::start(&run, &work.text, &mut send);
        let reply = work.run(&cancel, &pause, &mut |event| log.event(event, &mut send))?;
        let completed = reply.completed;
        let stopped = cancel.load(Ordering::SeqCst);
        Ok((log.finish(reply, stopped, &mut send), completed))
    })
    .await;
    // Also after a failure: the agent may have changed the folder before it.
    project_watch::nudge_thread(&app, &thread_id);
    let (reply, completed) = ran?;

    let (thread, kept) =
        workspace
            .lock()?
            .finish_run(&thread_id, &user_message.id, &run_id, reply.clone())?;
    let mut messages = Vec::new();
    if kept {
        messages.push(user_message);
        messages.extend(reply);
    }
    Ok(SendMessageResult {
        thread,
        messages,
        completed,
    })
}

/// What `summarize_thread` needs: the thread and how the agent runs, like a normal turn.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummarizeRequest {
    pub thread_id: String,
    pub model: String,
    pub effort: String,
    pub permission: Permission,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SummarizeResult {
    pub thread: ThreadSummary,
    /// It ended by itself: it was not stopped and did not fail.
    pub completed: bool,
}

/// The `/compact` run that makes the summary. Relies on the CLI handling it in print mode.
const COMPACT_PROMPT: &str = "/compact";
const SUMMARIZING: &str = "Summarizing thread...";
const SUMMARIZED: &str = "Summarized thread";

/// The `summarize` command: runs `/compact` in the thread's session, streaming like a turn.
/// Saves a "Summarizing thread..." divider first, "Summarized thread" once the session moved
/// on; a failed run drops the divider and saves the error instead.
#[tauri::command]
pub async fn summarize_thread(
    request: SummarizeRequest,
    on_event: Channel<TurnEvent>,
    workspace: State<'_, WorkspaceState>,
    agent: State<'_, Agent>,
    turns: State<'_, TurnRegistry>,
    providers: State<'_, Arc<Providers>>,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<SummarizeResult> {
    let SummarizeRequest {
        thread_id,
        model,
        effort,
        permission,
    } = request;
    let provider = check_model(&providers, &model, workspace.lock()?.thread(&thread_id)?)?;
    check_effort(&effort)?;
    if provider != Provider::Claude {
        return Err(AppError::InvalidInput("Commands need Claude Code".into()));
    }

    let bot = bots.store.of_thread(&thread_id);
    let (thread, project, cwd) = {
        let store = workspace.lock()?;
        let thread = store.thread(&thread_id)?.without_messages();
        if thread.session_id.is_none() {
            return Err(AppError::InvalidInput("Nothing to summarize yet".into()));
        }
        // The model picked since may be Claude's.
        if ran_elsewhere(&thread, provider) {
            return Err(AppError::InvalidInput(
                "Only a conversation with Claude Code can be summarized".into(),
            ));
        }
        let (project, cwd) = place_of(&store, &thread, bot.as_ref(), &bots)?;
        (thread, project, cwd)
    };

    let visit = visit(&project, &bots)?;
    let turn = turns.begin(&thread_id);
    let divider = new_message(MessageRole::Summary, SUMMARIZING.into());
    workspace.lock()?.append_messages(
        &thread_id,
        vec![divider.clone()],
        &model,
        &effort,
        permission,
        None,
    )?;
    let agent = agent.0.clone();
    let (turn_model, turn_effort) = (model.clone(), effort.clone());
    let turn_cancel = turn.cancel.clone();
    let turn_pause = turn.pause.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let _visit = visit;
        agent.respond(
            AgentRequest {
                project: &project,
                cwd: &cwd,
                thread: &thread,
                prompt: COMPACT_PROMPT,
                provider,
                model: &turn_model,
                effort: &turn_effort,
                permission,
                extra_dirs: &[],
                skills: &[],
                mcp: &[],
                cancel: &turn_cancel,
                pause: &turn_pause,
            },
            &mut |event| {
                let _ = on_event.send(event);
            },
        )
    })
    .await;
    let reply = match joined.map_err(AppError::internal) {
        Ok(Ok(reply)) => reply,
        Ok(Err(e)) | Err(e) => {
            // Never leave "Summarizing thread..." behind.
            workspace
                .lock()?
                .finish_summary(&thread_id, &divider.id, SUMMARIZED, Vec::new(), None)?;
            return Err(e);
        }
    };

    let completed = reply.completed;
    let thread = workspace.lock()?.finish_summary(
        &thread_id,
        &divider.id,
        SUMMARIZED,
        reply.messages,
        // A stopped or failed run has a session too, but no summary.
        reply.session.filter(|_| completed),
    )?;
    Ok(SummarizeResult { thread, completed })
}

/// The `clean` command: stops the thread's turn and parallel runs, then forgets its messages and session.
#[tauri::command]
pub async fn clean_thread(
    thread_id: String,
    workspace: State<'_, WorkspaceState>,
    turns: State<'_, TurnRegistry>,
) -> AppResult<ThreadSummary> {
    turns.stop_thread(&thread_id);
    workspace.lock()?.clear_thread(&thread_id)
}

/// What a card shows for an attached file: read in Rust by id, never a path.
#[tauri::command]
pub async fn preview_attachment(
    id: String,
    attachments: State<'_, Arc<AttachmentStore>>,
) -> AppResult<AttachmentPreview> {
    let store = attachments.inner().clone();
    blocking(move || Ok(store.preview(&id))).await
}

/// Stops the thread's running turn, or only the parallel run `run_id` of it: the reply so far is
/// saved, then "Stopped".
#[tauri::command]
pub fn stop_turn(thread_id: String, run_id: Option<String>, turns: State<'_, TurnRegistry>) {
    match run_id {
        Some(run) => turns.stop(&run_key(&thread_id, &run)),
        None => turns.stop(&thread_id),
    }
}

/// Freezes the parallel run `run_id` of a thread, with all it started, or lets it go on. Returns
/// whether it is paused: false for one that is over, or that could not be frozen.
#[tauri::command]
pub async fn pause_run(
    thread_id: String,
    run_id: String,
    paused: bool,
    turns: State<'_, TurnRegistry>,
) -> AppResult<bool> {
    let Some(pause) = turns.pause_of(&run_key(&thread_id, &run_id)) else {
        return Ok(false);
    };
    blocking(move || Ok(pause.set(paused, PAUSE_WAIT))).await
}
