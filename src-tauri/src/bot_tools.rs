//! What a bot's tools do in the app. Each acts on one of the bot's projects, as
//! `services::bot_policy` lets it, and what it makes runs with the model and effort of the turn
//! that asked and the permission of that project.

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use jiff::tz::TimeZone;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::commands;
use crate::commands::workspace::{
    check_effort, check_message, new_worktree, start_turn, SendMessageResult, SendRequest,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    Ability, Access, Automation, AutomationBranch, AutomationEvent, AutomationInput,
    AutomationNotify, Bot, BotInput, BotProject, GitOperation, MergeMethod, MergeState, Message,
    MessageRole, NewPullRequest, PullRequest, RunStatus, Thread, ThreadSummary,
};
use crate::project_watch;
use crate::scheduler::{self, Scheduler};
use crate::services::agent::Agent;
use crate::services::attachments::AttachmentStore;
use crate::services::automations::AutomationStore;
use crate::services::bot_policy;
use crate::services::bot_server::{BotTools, Caller};
use crate::services::bots::{self, Bots, ORCHESTRATOR};
use crate::services::builtin_skills::BuiltinSkills;
use crate::services::connector::ConnectionState;
use crate::services::git;
use crate::services::mcp::Mcp;
use crate::services::provider::{Permission, Providers};
use crate::services::pulls::{self, Pulls};
use crate::services::skills;
use crate::services::turns::{Turn, TurnRegistry};
use crate::services::workspace::{now_millis, WorkspaceStore};
use crate::state::WorkspaceState;

/// How many of a bot's threads work at once at most.
const MAX_WORKING: usize = 5;
const READ_MESSAGES: usize = 10;
const READ_EVENTS: usize = 50;
const MAX_MESSAGE_LEN: usize = 4000;
/// Lets a message the user queued, sent as a turn ends, go before a report.
const QUEUED_FIRST: Duration = Duration::from_millis(500);

pub struct AppTools {
    app: AppHandle,
    /// Held while a turn starts, so the count of those working stays true.
    starting: Mutex<()>,
    /// Held from the check that a folder is free until the thread that fixes it works.
    fixing: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArgs {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThreadArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorktreeArgs {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartArgs {
    message: String,
    worktree_id: Option<String>,
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendArgs {
    thread_id: String,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpenPullArgs {
    worktree_id: Option<String>,
    title: String,
    body: String,
    base: Option<String>,
    #[serde(default)]
    draft: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MergeArgs {
    number: u64,
    head_sha: String,
    method: Option<MergeMethod>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActivityArgs {
    after_id: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FixArgs {
    worktree_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AutomationArgs {
    name: String,
    prompt: String,
    cron: String,
    timezone: Option<String>,
    worktree_id: Option<String>,
    #[serde(default)]
    new_branch: bool,
    #[serde(default)]
    links: Vec<String>,
    #[serde(default)]
    ready: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Wanted {
    Project,
    Ability,
    Permission,
    Server,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RequestArgs {
    access: Wanted,
    project_id: Option<String>,
    ability: Option<Ability>,
    permission: Option<Permission>,
    server_id: Option<String>,
    why: String,
    bot_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateBotArgs {
    name: String,
    instructions: String,
    project_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AskBotArgs {
    bot_id: String,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BotArgs {
    bot_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LinkArgs {
    automation_id: String,
    links: Vec<String>,
}

impl BotTools for AppTools {
    fn tools(&self, caller: &Caller) -> Vec<Value> {
        self.bot(&caller.bot_id).map_or_else(
            |_| Vec::new(),
            |bot| bot_policy::tools_for(caller.permission, &bot),
        )
    }

    fn call(&self, caller: &Caller, name: &str, args: &Value) -> AppResult<Value> {
        // Read again each time, so a deleted bot can do nothing.
        let bot = self.bot(&caller.bot_id)?;
        bot_policy::check_turn(&bot, caller.permission, name)?;
        if !bot_policy::in_project(name)? {
            return match name {
                bot_policy::LIST_PROJECTS => {
                    let NoArgs {} = parse(args)?;
                    self.list_projects(&bot)
                }
                bot_policy::REQUEST_ACCESS => self.request_access(&bot, parse(args)?),
                "list_bots" => {
                    let NoArgs {} = parse(args)?;
                    self.list_bots()
                }
                "create_bot" => self.create_bot(caller, parse(args)?),
                "ask_bot" => self.ask_bot(parse(args)?),
                "read_bot" => self.read_bot(parse(args)?),
                _ => Err(AppError::NotFound("Unknown tool".into())),
            };
        }
        let mut args = args.clone();
        let project_id = args.as_object_mut().and_then(|a| a.remove("projectId"));
        let project_id = project_id.as_ref().and_then(Value::as_str).ok_or_else(|| {
            AppError::InvalidInput("Say the projectId; `list_projects` has them".into())
        })?;
        let project = bot_policy::check(&bot, project_id, name)?;
        let args = &args;
        match name {
            "list_worktrees" => {
                let NoArgs {} = parse(args)?;
                self.list_worktrees(project)
            }
            "list_threads" => {
                let NoArgs {} = parse(args)?;
                self.list_threads(&bot, project)
            }
            "read_thread" => self.read_thread(&bot, project, parse(args)?),
            "list_automations" => {
                let NoArgs {} = parse(args)?;
                Ok(self.list_automations(project))
            }
            "list_pull_requests" => {
                let NoArgs {} = parse(args)?;
                self.list_pull_requests(project)
            }
            "list_activity" => Ok(self.list_activity(project, parse(args)?)),
            "create_worktree" => self.create_worktree(project, parse(args)?),
            "start_thread" => self.start_thread(&bot, project, caller, parse(args)?),
            "send_to_thread" => self.send_to_thread(&bot, project, caller, parse(args)?),
            "create_automation" => self.create_automation(project, caller, parse(args)?),
            "link_automations" => self.link_automations(project, parse(args)?),
            "open_pull_request" => self.open_pull_request(project, parse(args)?),
            "merge_pull_request" => self.merge_pull_request(project, parse(args)?),
            "fix_conflicts" => self.fix_conflicts(&bot, project, caller, parse(args)?),
            _ => Err(AppError::NotFound("Unknown tool".into())),
        }
    }
}

impl AppTools {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            starting: Mutex::default(),
            fixing: Mutex::default(),
        }
    }

    /// The bot as its tools see it.
    fn bot(&self, id: &str) -> AppResult<Bot> {
        let bot = self.app.state::<Arc<Bots>>().store.get(id)?;
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        Ok(bots::as_run(bot, store.projects()))
    }

    /// The threads that are a bot's chat. Read it before locking the workspace.
    fn chats(&self) -> Vec<String> {
        let list = self.app.state::<Arc<Bots>>().store.list();
        list.into_iter().filter_map(|b| b.thread_id).collect()
    }

    fn request_access(&self, caller: &Bot, args: RequestArgs) -> AppResult<Value> {
        let invalid = |why: &str| AppError::InvalidInput(why.into());
        let own = caller.id == ORCHESTRATOR;
        let target = asked_for(&caller.id, args.bot_id, &args.access)?;
        let bots = self.app.state::<Arc<Bots>>();
        let saved = bots.store.get(&target)?;
        let project_id = || {
            let id = args.project_id.clone();
            id.ok_or_else(|| invalid("Say the projectId"))
        };
        // One the bot has, as there is a policy to change only there.
        let own_project = || -> AppResult<String> {
            let id = project_id()?;
            match saved.project(&id) {
                Some(_) => Ok(id),
                None if own => Err(invalid(
                    "That bot doesn't have that project. Ask for the project first",
                )),
                None => Err(AppError::NotFound("Project not found".into())),
            }
        };
        let access = match args.access {
            Wanted::Project => {
                let project_id = project_id()?;
                let workspace = self.app.state::<WorkspaceState>();
                workspace.lock()?.project(&project_id)?;
                Access::Project { project_id }
            }
            Wanted::Ability => Access::Ability {
                project_id: own_project()?,
                ability: args.ability.ok_or_else(|| invalid("Say the ability"))?,
            },
            Wanted::Permission => Access::Permission {
                project_id: own_project()?,
                permission: args
                    .permission
                    .ok_or_else(|| invalid("Say the permission"))?,
            },
            Wanted::Server => {
                let server_id = args.server_id.ok_or_else(|| invalid("Say the serverId"))?;
                let servers = self.app.state::<Arc<Mcp>>().list().servers;
                let connected = servers
                    .iter()
                    .any(|s| s.id == server_id && s.state != ConnectionState::Disconnected);
                if !connected {
                    return Err(invalid("No server with that id is connected"));
                }
                Access::Server { server_id }
            }
        };
        let new = bots.store.ask(&target, access, &args.why, now_millis())?;
        if new {
            self.app.state::<Scheduler>().send_bot(&bots.store, &target);
        }
        Ok(json!({
            "requested": new,
            "note": match new {
                true => "The user answers it in the bot's settings",
                false => "The same request already waits for the user's answer",
            },
        }))
    }

    fn list_bots(&self) -> AppResult<Value> {
        let list = self.app.state::<Arc<Bots>>().store.list();
        let turns = self.app.state::<TurnRegistry>();
        list.into_iter()
            .filter(|b| b.id != ORCHESTRATOR)
            .map(|bot| {
                let working = bot.thread_id.as_ref().is_some_and(|t| turns.working(t) > 0);
                Ok(json!({
                    "id": bot.id,
                    "name": bot.name,
                    "instructions": clip(&bot.instructions),
                    "projects": self.list_projects(&bot)?,
                    "servers": bot.servers,
                    "requests": bot.requests,
                    "working": working,
                }))
            })
            .collect::<AppResult<Vec<Value>>>()
            .map(Value::from)
    }

    fn create_bot(&self, caller: &Caller, args: CreateBotArgs) -> AppResult<Value> {
        let input = BotInput {
            name: args.name,
            instructions: args.instructions,
            model: caller.model.clone(),
            effort: caller.effort.clone(),
            projects: args
                .project_ids
                .into_iter()
                .map(bots::new_project)
                .collect(),
            servers: Vec::new(),
        };
        let (_, bot) = commands::bots::save(&self.app, None, input)?;
        let store = &self.app.state::<Arc<Bots>>().store;
        self.app.state::<Scheduler>().send_bot(store, &bot.id);
        Ok(json!({"botId": bot.id}))
    }

    fn ask_bot(&self, args: AskBotArgs) -> AppResult<Value> {
        let refuse = |why: &str| AppError::InvalidInput(why.into());
        if args.bot_id == ORCHESTRATOR {
            return Err(refuse("You can't ask yourself"));
        }
        // Everything that can be checked is, before a chat is made for it.
        let message = check_message(&args.message)?;
        let bots = self.app.state::<Arc<Bots>>();
        // Held until the turn started, so the count of those working stays true.
        let _starting = self.starting.lock().unwrap_or_else(|e| e.into_inner());
        let bot = bots.store.get(&args.bot_id)?;
        let Some(home) = bot.projects.first() else {
            return Err(refuse(
                "That bot has no projects. The user has to give it one",
            ));
        };
        let workspace = self.app.state::<WorkspaceState>();
        let turns = self.app.state::<TurnRegistry>();
        let chat = bot.thread_id.as_deref();
        if chat.is_some_and(|id| turns.working(id) > 0) {
            return Err(refuse("That bot is working. Wait for it to end"));
        }
        let chats = self.chats();
        let (asked, model, effort) = {
            let store = workspace.lock()?;
            let by_me = |id: &&String| {
                let thread = store.thread(id);
                thread.is_ok_and(|t| asked_by(&t.messages, ORCHESTRATOR))
            };
            let working = chats.iter().filter(|id| turns.working(id) > 0);
            let chat = chat.and_then(|id| store.thread(id).ok());
            let model = chat.and_then(|t| t.model.clone());
            let effort = chat.and_then(|t| t.effort.clone());
            (
                working.filter(by_me).count(),
                model.unwrap_or_else(|| bot.model.clone()),
                effort.unwrap_or_else(|| bot.effort.clone()),
            )
        };
        if asked >= MAX_WORKING {
            return Err(refuse(
                "5 bots are already working for you. Wait for one to end",
            ));
        }
        // A chat keeps its model, so only one of no provider is refused.
        let providers = self.app.state::<Arc<Providers>>();
        providers.check_model(&model, &[Some(&model)])?;
        check_effort(&effort)?;
        let (_, chat, made) = commands::bots::open_chat(&bots, &workspace, &bot.id)?;
        if made {
            self.app.state::<Scheduler>().send_bot(&bots.store, &bot.id);
        }
        let permission = chat.permission.unwrap_or(home.permission);
        let caller = Caller {
            bot_id: ORCHESTRATOR.into(),
            model,
            effort,
            permission,
            onward: true,
        };
        if let Err(e) = self.start(chat.id.clone(), message, &caller, permission) {
            // The webview never got the thread: the next open makes the chat again.
            if made {
                if let Err(e) = workspace.lock()?.delete_thread(&chat.id) {
                    log::warn!("could not delete a chat that did not start: {e}");
                }
            }
            return Err(e);
        }
        Ok(json!({"botId": bot.id}))
    }

    fn read_bot(&self, args: BotArgs) -> AppResult<Value> {
        let bot = self.app.state::<Arc<Bots>>().store.get(&args.bot_id)?;
        if bot.id == ORCHESTRATOR {
            return Err(AppError::InvalidInput("That is you".into()));
        }
        let turns = self.app.state::<TurnRegistry>();
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        let chat = bot.thread_id.as_deref();
        let chat = chat.and_then(|id| store.thread(id).ok());
        let threads: Vec<Value> = store
            .snapshot()
            .threads
            .iter()
            .filter(|t| t.bot_id.as_ref() == Some(&bot.id) && bot.thread_id.as_ref() != Some(&t.id))
            .filter_map(|t| store.thread(&t.id).ok())
            .map(|t| self.summary(t))
            .collect();
        Ok(json!({
            "working": chat.is_some_and(|t| turns.working(&t.id) > 0),
            "messages": chat.map_or_else(Vec::new, last_messages),
            "threads": threads,
            "requests": bot.requests,
        }))
    }

    fn list_projects(&self, bot: &Bot) -> AppResult<Value> {
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        let projects: Vec<Value> = bot
            .projects
            .iter()
            .filter_map(|p| {
                let name = &store.project(&p.project_id).ok()?.name;
                Some(json!({
                    "id": p.project_id,
                    "name": name,
                    "permission": p.permission,
                    "can": p.can,
                }))
            })
            .collect();
        Ok(json!(projects))
    }

    fn list_worktrees(&self, project: &BotProject) -> AppResult<Value> {
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        let name = &store.project(&project.project_id)?.name;
        let worktrees: Vec<Value> = store
            .snapshot()
            .worktrees
            .into_iter()
            .filter(|w| w.project_id == project.project_id)
            .map(|w| json!({"id": w.id, "name": w.name}))
            .collect();
        Ok(json!({"project": name, "worktrees": worktrees}))
    }

    fn summary(&self, thread: &Thread) -> Value {
        let working = self.app.state::<TurnRegistry>().is_running(&thread.id);
        json!({
            "id": thread.id,
            "title": thread.title,
            "projectId": thread.project_id,
            "worktreeId": thread.worktree_id,
            "working": working,
        })
    }

    fn list_threads(&self, bot: &Bot, project: &BotProject) -> AppResult<Value> {
        let chats = self.chats();
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        let threads: Vec<Value> = workers(bot, &chats, &project.project_id, &store)
            .iter()
            .filter_map(|id| store.thread(id).ok())
            .map(|thread| self.summary(thread))
            .collect();
        Ok(json!(threads))
    }

    fn read_thread(&self, bot: &Bot, project: &BotProject, args: ThreadArgs) -> AppResult<Value> {
        let chats = self.chats();
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        let thread = worker(bot, &chats, &project.project_id, &store, &args.thread_id)?;
        let mut read = self.summary(thread);
        read["messages"] = json!(last_messages(thread));
        Ok(read)
    }

    fn list_automations(&self, project: &BotProject) -> Value {
        let store = self.app.state::<Arc<AutomationStore>>();
        let automations: Vec<Value> = store
            .list()
            .into_iter()
            .filter(|a| in_project(&store, &project.project_id, &a.id).is_ok())
            .map(|a| describe(&a))
            .collect();
        json!(automations)
    }

    fn list_activity(&self, project: &BotProject, args: ActivityArgs) -> Value {
        let bots = self.app.state::<Arc<Bots>>();
        let after = args.after_id.unwrap_or(0);
        let mut events = bots.activity.since(&project.project_id, after);
        json!(events.split_off(events.len().saturating_sub(READ_EVENTS)))
    }

    /// The project's folder, or that worktree of it, with its id.
    fn folder(
        &self,
        project: &BotProject,
        worktree_id: Option<&str>,
    ) -> AppResult<(String, PathBuf)> {
        let workspace = self.app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        if let Some(id) = worktree_id {
            own_worktree(&project.project_id, &store, id)?;
        }
        let id = worktree_id.unwrap_or(&project.project_id);
        Ok((id.to_string(), store.project_root(id)?))
    }

    fn list_pull_requests(&self, project: &BotProject) -> AppResult<Value> {
        let folders: Vec<(String, String, AppResult<PathBuf>)> = {
            let workspace = self.app.state::<WorkspaceState>();
            let store = workspace.lock()?;
            let own = store.project(&project.project_id)?;
            let worktrees = store.snapshot().worktrees.into_iter();
            let worktrees = worktrees.filter(|w| w.project_id == own.id);
            std::iter::once((own.id.clone(), own.name.clone()))
                .chain(worktrees.map(|w| (w.id, w.name)))
                .map(|(id, name)| {
                    let root = store.project_root(&id);
                    (id, name, root)
                })
                .collect()
        };
        let provider = self.app.state::<Pulls>().0.clone();
        let mut listed = Vec::new();
        let mut unread = Vec::new();
        for (id, name, root) in folders {
            let read = root.and_then(|root| {
                let overview = git::overview(&root)?;
                let Some(branch) = overview.branch else {
                    return Ok(None);
                };
                if overview.default_branch.as_ref() == Some(&branch) {
                    return Ok(None);
                }
                let pulls: Vec<Value> = provider
                    .for_branch(&root, &branch)?
                    .iter()
                    .filter(|p| matches!(p.state.as_str(), "open" | "draft"))
                    .map(describe_pull)
                    .collect();
                Ok(Some(
                    json!({"folderId": id, "branch": branch, "pullRequests": pulls}),
                ))
            });
            match read {
                Ok(folder) => listed.extend(folder),
                Err(e) => {
                    unread.push(json!({"folderId": id, "name": name, "why": e.public_message()}))
                }
            }
        }
        Ok(json!({"folders": listed, "unread": unread}))
    }

    fn create_worktree(&self, project: &BotProject, args: WorktreeArgs) -> AppResult<Value> {
        let worktree = new_worktree(&self.app, &project.project_id, &args.name)?;
        let made = json!({"id": worktree.id, "name": worktree.name});
        self.app
            .state::<Scheduler>()
            .send(AutomationEvent::WorktreeAdded { worktree });
        Ok(made)
    }

    fn start_thread(
        &self,
        bot: &Bot,
        project: &BotProject,
        caller: &Caller,
        args: StartArgs,
    ) -> AppResult<Value> {
        self.new_worker(
            bot,
            &project.project_id,
            args.worktree_id.as_deref(),
            args.title.as_deref(),
            args.message,
            caller,
            project.permission,
        )
    }

    /// Makes a thread of the bot's and starts it on `message`.
    #[allow(clippy::too_many_arguments)]
    fn new_worker(
        &self,
        bot: &Bot,
        project_id: &str,
        worktree_id: Option<&str>,
        title: Option<&str>,
        message: String,
        caller: &Caller,
        permission: Permission,
    ) -> AppResult<Value> {
        let _starting = self.make_room(bot)?;
        let workspace = self.app.state::<WorkspaceState>();
        let thread_id = {
            let mut store = workspace.lock()?;
            if let Some(id) = worktree_id {
                own_worktree(project_id, &store, id)?;
            }
            let thread = store.create_bot_thread(
                project_id,
                worktree_id,
                &bot.id,
                title,
                &caller.model,
                &caller.effort,
                permission,
            )?;
            thread.id
        };
        if let Err(e) = self.start(thread_id.clone(), message, caller, permission) {
            if let Err(e) = workspace.lock()?.delete_thread(&thread_id) {
                log::warn!("could not delete a thread that did not start: {e}");
            }
            return Err(e);
        }
        Ok(json!({"threadId": thread_id}))
    }

    fn send_to_thread(
        &self,
        bot: &Bot,
        project: &BotProject,
        caller: &Caller,
        args: SendArgs,
    ) -> AppResult<Value> {
        let _starting = self.make_room(bot)?;
        let chats = self.chats();
        worker(
            bot,
            &chats,
            &project.project_id,
            &*self.app.state::<WorkspaceState>().lock()?,
            &args.thread_id,
        )?;
        self.start(
            args.thread_id.clone(),
            args.message,
            caller,
            project.permission,
        )?;
        Ok(json!({"threadId": args.thread_id}))
    }

    /// Refuses when too many of the bot's threads work. Keep the guard until the turn started.
    fn make_room(&self, bot: &Bot) -> AppResult<std::sync::MutexGuard<'_, ()>> {
        // It guards no data.
        let starting = self.starting.lock().unwrap_or_else(|e| e.into_inner());
        let turns = self.app.state::<TurnRegistry>();
        let chats = self.chats();
        let workspace = self.app.state::<WorkspaceState>();
        let workers: Vec<String> = {
            let store = workspace.lock()?;
            let projects = bot.projects.iter();
            projects
                .flat_map(|p| workers(bot, &chats, &p.project_id, &store))
                .collect()
        };
        if workers.iter().filter(|id| turns.is_running(id)).count() >= MAX_WORKING {
            return Err(AppError::InvalidInput(
                "5 of your threads are already working. Wait for one to end".into(),
            ));
        }
        Ok(starting)
    }

    /// Starts a turn on a thread of its own, written by the caller, and waits until it started or could not.
    fn start(
        &self,
        thread_id: String,
        text: String,
        caller: &Caller,
        permission: Permission,
    ) -> AppResult<()> {
        let request = SendRequest {
            thread_id,
            text,
            model: caller.model.clone(),
            effort: caller.effort.clone(),
            permission,
            attachment_ids: Vec::new(),
            references: Vec::new(),
            comments: Vec::new(),
            written_by: Some(caller.bot_id.clone()),
            onward: caller.onward,
        };
        let app = self.app.clone();
        let (answer, answered) = mpsc::channel();
        std::thread::Builder::new()
            .name("bot-turn".into())
            .spawn(move || run_turn(&app, request, &answer))?;
        answered.recv().map_err(AppError::internal)?
    }

    fn create_automation(
        &self,
        project: &BotProject,
        caller: &Caller,
        args: AutomationArgs,
    ) -> AppResult<Value> {
        if args.ready {
            bot_policy::require(project, Ability::Schedule)?;
        }
        if let Some(id) = self.app.state::<Arc<Mcp>>().mentions(&args.prompt) {
            return Err(AppError::InvalidInput(format!(
                "You can't give an automation the MCP server @{id}. The user has to add it \
                 themselves"
            )));
        }
        let providers = self.app.state::<Arc<Providers>>();
        let provider = providers.check_model(&caller.model, &[])?;
        check_effort(&caller.effort)?;
        let root = {
            let workspace = self.app.state::<WorkspaceState>();
            let workspace = workspace.lock()?;
            let worktree_id = args.worktree_id.as_deref();
            if let Some(id) = worktree_id {
                own_worktree(&project.project_id, &workspace, id)?;
            }
            scheduler::check_folder(&workspace, &project.project_id, worktree_id)?;
            workspace.project_root(worktree_id.unwrap_or(&project.project_id))?
        };
        // A run expands a `/skill` as if the user had asked for it.
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let shipped = self.app.state::<Arc<BuiltinSkills>>().of(provider).list();
        let asked = skills::requested(&args.prompt, provider, &root, home.as_deref(), &shipped);
        if let Some(skill) = asked.first() {
            return Err(AppError::InvalidInput(format!(
                "You can't give an automation the skill /{}. The user has to add it themselves",
                skill.name
            )));
        }
        let store = self.app.state::<Arc<AutomationStore>>();
        check_new_links(&store, project, &args.links, &[])?;
        // Linking a Ready one moves where its schedule runs.
        if any_ready(&store, &args.links)? {
            bot_policy::require(project, Ability::Schedule)?;
        }
        let timezone = match args.timezone {
            Some(timezone) => timezone,
            None => TimeZone::system()
                .iana_name()
                .ok_or_else(|| AppError::InvalidInput("Say the time zone".into()))?
                .to_string(),
        };
        let input = AutomationInput {
            name: args.name,
            prompt: args.prompt,
            cron: args.cron,
            timezone,
            project_id: project.project_id.clone(),
            worktree_id: args.worktree_id,
            reuse_thread: false,
            branch: match args.new_branch {
                true => AutomationBranch::New,
                false => AutomationBranch::Current,
            },
            thread_id: None,
            more_targets: Vec::new(),
            model: caller.model.clone(),
            effort: caller.effort.clone(),
            permission: project.permission,
            notify: AutomationNotify::All,
            paused: !args.ready,
            template: None,
            links: args.links,
        };
        let automation = store.save(None, input, now_millis())?;
        let scheduler = self.app.state::<Scheduler>();
        scheduler.wake();
        scheduler.send_changed(&store, &automation.id);
        Ok(describe(&automation))
    }

    fn link_automations(&self, project: &BotProject, args: LinkArgs) -> AppResult<Value> {
        let store = self.app.state::<Arc<AutomationStore>>();
        let id = args.automation_id;
        let head = in_project(&store, &project.project_id, &id)?;
        let had = store.get(&id)?.links;
        check_new_links(&store, project, &args.links, &had)?;
        let added = args.links.iter().filter(|l| !had.contains(l));
        let removed: Vec<&String> = had.iter().filter(|l| !args.links.contains(l)).collect();
        // Unlinked, it is back in its own folders, which may be another project's.
        for link in &removed {
            let own = store.get(link)?.targets();
            if own.iter().any(|t| t.project_id != project.project_id) {
                return Err(AppError::InvalidInput(
                    "Unlinking that one would move it to another project, so the user has to do it"
                        .into(),
                ));
            }
        }
        // What follows a Ready one runs on its schedule, and a Ready one linked or unlinked
        // changes where its own runs.
        if !head.paused || any_ready(&store, added.chain(removed))? {
            bot_policy::require(project, Ability::Schedule)?;
        }
        let automation = store.set_links(&id, args.links, now_millis())?;
        self.app.state::<Scheduler>().send_changed(&store, &id);
        Ok(describe(&automation))
    }

    fn open_pull_request(&self, project: &BotProject, args: OpenPullArgs) -> AppResult<Value> {
        let (folder_id, root) = self.folder(project, args.worktree_id.as_deref())?;
        let branch = git::overview(&root)?
            .branch
            .ok_or_else(|| AppError::InvalidInput("That folder is on no branch".into()))?;
        let provider = self.app.state::<Pulls>().0.clone();
        let base = match args.base {
            Some(base) => base,
            None => provider.plan(&root, &branch)?.base,
        };
        let pull = NewPullRequest {
            title: args.title,
            body: args.body,
            base: base.clone(),
            draft: args.draft,
            reviewers: Vec::new(),
            assignees: Vec::new(),
            labels: Vec::new(),
        };
        let note = pulls::open(provider.as_ref(), &root, &branch, pull)?;
        project_watch::nudge(&self.app, &folder_id);
        Ok(json!({"branch": branch, "base": base, "note": note}))
    }

    fn merge_pull_request(&self, project: &BotProject, args: MergeArgs) -> AppResult<Value> {
        let (_, root) = self.folder(project, None)?;
        let provider = self.app.state::<Pulls>().0.clone();
        let pull = provider.details(&root, args.number)?.pull;
        let refuse = |why: &str| Err(AppError::InvalidInput(why.into()));
        if pull.state != "open" {
            return refuse("That pull request isn't open");
        }
        let Some(merge) = pull.merge else {
            return refuse("Can't tell whether it can be merged");
        };
        if merge.head_sha != args.head_sha {
            return refuse("Its last commit isn't the one you read. List the pull requests again");
        }
        if merge.state != MergeState::Ready || merge.head_sha.is_empty() {
            let why = merge
                .reason
                .as_deref()
                .unwrap_or("The forge doesn't say it is ready");
            return refuse(why);
        }
        let Some(method) = args.method.or_else(|| merge.methods.first().copied()) else {
            return refuse("The repository allows no way to merge it");
        };
        if !merge.methods.contains(&method) {
            return refuse("The repository doesn't allow that method");
        }
        provider.merge(&root, args.number, method, &args.head_sha)?;
        // Its branch may be checked out in any of them.
        project_watch::nudge_project(&self.app, &project.project_id);
        Ok(json!({"merged": args.number}))
    }

    /// Whether an agent works in a thread of the folder, besides the one waiting for this.
    fn at_work(&self, bot: &Bot, folder_id: &str) -> AppResult<bool> {
        let workspace = self.app.state::<WorkspaceState>();
        let turns = self.app.state::<TurnRegistry>();
        let store = workspace.lock()?;
        let threads = store.threads_in(folder_id);
        Ok(threads.iter().any(|id| {
            let there = store
                .thread(id)
                .is_ok_and(|t| t.worktree_id.as_deref().unwrap_or(&t.project_id) == folder_id);
            // One of the chat's is the caller, its turn or a parallel run.
            let waiting = usize::from(bot.thread_id.as_ref() == Some(id));
            there && turns.working(id) > waiting
        }))
    }

    /// Full access, as git needs it, on a text of the app's own.
    fn fix_conflicts(
        &self,
        bot: &Bot,
        project: &BotProject,
        caller: &Caller,
        args: FixArgs,
    ) -> AppResult<Value> {
        let worktree_id = args.worktree_id.as_deref();
        let (folder_id, root) = self.folder(project, worktree_id)?;
        let overview = git::overview(&root)?;
        let refuse = |why: &str| AppError::InvalidInput(why.into());
        if overview.branch.is_some() && overview.branch == overview.default_branch {
            return Err(refuse("That folder is on the default branch"));
        }
        let message = match git::conflicts(&root)? {
            (Some(operation), _) => finish_message(operation),
            (None, conflicts_with) => {
                let branch = overview
                    .branch
                    .ok_or_else(|| refuse("That folder is on no branch"))?;
                // The branch's name is never put in the text: a bot can choose it.
                let provider = self.app.state::<Pulls>().0.clone();
                let pulls = provider.for_branch(&root, &branch).unwrap_or_default();
                let conflicting = |p: &PullRequest| {
                    p.merge
                        .as_ref()
                        .is_some_and(|m| m.state == MergeState::Conflicts)
                };
                if conflicts_with.is_none() && !pulls.iter().any(conflicting) {
                    return Err(refuse("There are no conflicts to fix"));
                }
                let of_state = |state: &str| pulls.iter().find(|p| p.state == state);
                let onto = match of_state("open").or_else(|| of_state("draft")) {
                    Some(pull) => {
                        format!("origin/{}", provider.details(&root, pull.number)?.base)
                    }
                    None => {
                        conflicts_with.ok_or_else(|| refuse("There are no conflicts to fix"))?
                    }
                };
                rebase_message(&onto)
            }
        };
        // Two agents must not rebase one checkout.
        let _fixing = self.fixing.lock().unwrap_or_else(|e| e.into_inner());
        if self.at_work(bot, &folder_id)? {
            return Err(refuse("A thread is already working in that folder"));
        }
        self.new_worker(
            bot,
            &project.project_id,
            worktree_id,
            None,
            message,
            caller,
            Permission::Full,
        )
    }
}

/// A turn a bot started, from its first answer to its end. The webview hears of it as of an
/// automation's run.
fn run_turn(app: &AppHandle, request: SendRequest, answer: &Sender<AppResult<()>>) {
    let turns = app.state::<TurnRegistry>();
    let Some(turn) = turns.try_begin(&request.thread_id) else {
        // The one waiting only goes away with the app.
        let _ = answer.send(Err(AppError::InvalidInput("That thread is busy".into())));
        return;
    };
    hold(app, request, turn, answer);
}

/// `run_turn` with the thread's turn already taken. Whoever asked is told how it ended.
fn hold(app: &AppHandle, request: SendRequest, turn: Turn<'_>, answer: &Sender<AppResult<()>>) {
    // The one waiting only goes away with the app.
    let refuse = |e| {
        let _ = answer.send(Err(e));
    };
    let workspace = app.state::<WorkspaceState>();
    let scheduler = app.state::<Scheduler>();
    let thread_id = request.thread_id.clone();
    let chat_of = app.state::<Arc<Bots>>().store.of_thread(&thread_id);
    let (asker, onward) = (request.written_by.clone(), request.onward);
    // The bot's model stays usable for it if it leaves the list: a thread keeps the one it has.
    let started = workspace
        .lock()
        .and_then(|mut w| w.set_thread_model(&thread_id, &request.model))
        .and_then(|_| {
            start_turn(
                request,
                &workspace,
                &app.state::<Agent>(),
                &app.state::<Arc<AttachmentStore>>(),
                &app.state::<Arc<Providers>>(),
                &app.state::<Arc<BuiltinSkills>>(),
                &app.state::<Arc<Mcp>>(),
                &app.state::<Arc<Bots>>(),
                move |_| turn,
            )
        });
    let (turn, started) = match started {
        Ok(started) => started,
        Err(e) => return refuse(e),
    };
    let summary = started.thread.clone();
    scheduler.send(AutomationEvent::TurnStarted {
        automation_id: None,
        worktree: None,
        thread: started.thread.clone(),
        messages: started.saved.clone(),
    });
    let _ = answer.send(Ok(()));

    let reply = started.run(&turn.cancel, &turn.pause, &mut |event| {
        scheduler.send(AutomationEvent::Turn {
            thread_id: thread_id.clone(),
            event,
        });
    });
    let stopped = turn.cancel.load(Ordering::SeqCst);
    let result = reply.and_then(|reply| started.finish(&workspace, reply));
    let end = result
        .as_ref()
        .map(|r| (r.messages.as_slice(), r.completed));
    project_watch::turn_ended(app, &summary, end, stopped);
    let ran = match &chat_of {
        Some(bot) => Some(Ran::Chat(&bot.id)),
        None => asker.as_deref().map(Ran::Worker),
    };
    let due = ran.and_then(|ran| due(app, ran, onward, &summary, &result, stopped));
    let (thread, messages, completed) = match result {
        Ok(result) => (Some(result.thread), result.messages, result.completed),
        Err(e) => {
            log::error!("a bot's turn failed: {e}");
            (None, Vec::new(), false)
        }
    };
    // Sent while `turn` is still held, so quitting waits for what was saved.
    scheduler.send(AutomationEvent::TurnEnded {
        automation_id: None,
        thread,
        thread_id: thread_id.clone(),
        messages,
        completed,
        continues: false,
    });
    drop(turn);
    if let Some(due) = due {
        deliver(app, due);
    }
}

/// A turn a bot asked for, by where it ran.
#[derive(Clone, Copy)]
enum Ran<'a> {
    /// The chat of this bot.
    Chat(&'a str),
    /// A thread this bot started.
    Worker(&'a str),
}

/// A report still to be sent.
struct Due {
    /// The thread the work ran in.
    from: String,
    /// The bot whose work it is.
    about: String,
    /// The bot whose chat is told.
    to: String,
    text: String,
    onward: bool,
}

/// Who is told how a turn ended, and what.
fn report(
    ran: Ran,
    onward: bool,
    status: RunStatus,
    said: Option<&str>,
    title: &str,
) -> Option<(String, String)> {
    // The user did it.
    if status == RunStatus::Stopped {
        return None;
    }
    let done = status == RunStatus::Completed;
    let said = said.map(clip);
    match ran {
        Ran::Worker(bot) => {
            let how = match (done, said) {
                (true, Some(answer)) => format!("finished.\n\n{answer}"),
                (true, None) => "finished.".into(),
                (false, why) => format!("failed: {}", why.unwrap_or_default()),
            };
            Some((bot.into(), format!("Thread \"{title}\" {how}")))
        }
        Ran::Chat(bot) => (onward && bot != ORCHESTRATOR).then(|| {
            let text = match (done, said) {
                (true, Some(answer)) => answer,
                (true, None) => "It ended without an answer.".into(),
                (false, why) => format!("Failed: {}", why.unwrap_or_default()),
            };
            (ORCHESTRATOR.into(), text)
        }),
    }
}

/// The report a finished turn owes, none when its thread is gone.
fn due(
    app: &AppHandle,
    ran: Ran,
    onward: bool,
    thread: &ThreadSummary,
    result: &AppResult<SendMessageResult>,
    stopped: bool,
) -> Option<Due> {
    let workspace = app.state::<WorkspaceState>();
    let title = workspace
        .lock()
        .ok()?
        .thread(&thread.id)
        .ok()?
        .title
        .clone();
    let (status, said) = match result {
        Ok(result) => {
            let (status, said) = scheduler::outcome(&result.messages, result.completed, stopped);
            (status, said.map(str::to_string))
        }
        Err(e) => (RunStatus::Failed, Some(e.public_message())),
    };
    let (to, text) = report(ran, onward, status, said.as_deref(), &title)?;
    let (Ran::Chat(about) | Ran::Worker(about)) = ran;
    Some(Due {
        from: thread.id.clone(),
        about: about.into(),
        to,
        text,
        onward,
    })
}

/// Sends a report to its chat once that is free, on the thread of the turn that ended.
fn deliver(app: &AppHandle, due: Due) {
    let bots = app.state::<Arc<Bots>>();
    // A chat that is gone is not made again.
    let Some(chat) = bots.store.get(&due.to).ok().and_then(|b| b.thread_id) else {
        return;
    };
    let turns = app.state::<TurnRegistry>();
    let turn = loop {
        if !turns.wait_free(&chat) {
            return;
        }
        std::thread::sleep(QUEUED_FIRST);
        // None when something else started meanwhile: wait for that too.
        if let Some(turn) = turns.try_begin(&chat) {
            break turn;
        }
    };
    // Read now, as any of it may be gone since.
    let (Ok(to), Ok(_)) = (bots.store.get(&due.to), bots.store.get(&due.about)) else {
        return;
    };
    if to.thread_id.as_ref() != Some(&chat) {
        return;
    }
    let request = {
        let workspace = app.state::<WorkspaceState>();
        let Ok(store) = workspace.lock() else {
            return;
        };
        let (Ok(thread), Ok(_)) = (store.thread(&chat), store.thread(&due.from)) else {
            return;
        };
        SendRequest {
            thread_id: chat.clone(),
            text: due.text,
            model: thread.model.clone().unwrap_or(to.model),
            effort: thread.effort.clone().unwrap_or(to.effort),
            permission: thread.permission.unwrap_or_default(),
            attachment_ids: Vec::new(),
            references: Vec::new(),
            comments: Vec::new(),
            written_by: Some(due.about),
            onward: due.onward,
        }
    };
    let (answer, answered) = mpsc::channel();
    hold(app, request, turn, &answer);
    if let Ok(Err(e)) = answered.try_recv() {
        log::warn!("a report was not delivered: {e}");
    }
}

fn parse<T: DeserializeOwned>(args: &Value) -> AppResult<T> {
    T::deserialize(args).map_err(|e| AppError::InvalidInput(format!("Wrong arguments: {e}")))
}

/// A thread started for work in the project, and no bot's chat: one the bot started, or any bot's
/// for the orchestrator.
fn is_worker(bot: &Bot, chats: &[String], project_id: &str, thread: &Thread) -> bool {
    let started = thread.bot_id.as_ref();
    started.is_some_and(|by| bot.id == ORCHESTRATOR || *by == bot.id)
        && thread.project_id == project_id
        && !chats.contains(&thread.id)
}

/// The bot a request is for: the caller, or the one the orchestrator says.
fn asked_for(caller: &str, bot_id: Option<String>, access: &Wanted) -> AppResult<String> {
    let invalid = |why: &str| AppError::InvalidInput(why.into());
    let own = caller == ORCHESTRATOR;
    let target = match bot_id {
        Some(_) if !own => return Err(invalid("You can only ask for yourself")),
        Some(id) => id,
        None if own && !matches!(access, Wanted::Server) => {
            return Err(invalid("Say the botId it is for"))
        }
        None => caller.to_string(),
    };
    if matches!(access, Wanted::Project) {
        if !own {
            return Err(invalid("Only the orchestrator can ask for a project"));
        }
        if target == ORCHESTRATOR {
            return Err(invalid("The orchestrator has no projects of its own"));
        }
    }
    Ok(target)
}

/// Whether the chat's turn answers a message of `bot_id`.
fn asked_by(messages: &[Message], bot_id: &str) -> bool {
    // A run of the user's next to it changes nothing of who the turn answers.
    let own = |m: &&Message| m.role == MessageRole::User && m.run.is_none();
    let last = messages.iter().rev().find(own);
    last.is_some_and(|m| m.bot_id.as_deref() == Some(bot_id))
}

/// The ids of the bot's worker threads in the project, its worktrees' too.
fn workers(bot: &Bot, chats: &[String], project_id: &str, store: &WorkspaceStore) -> Vec<String> {
    let threads = store.threads_in(project_id).into_iter();
    threads
        .filter(|id| {
            store
                .thread(id)
                .is_ok_and(|t| is_worker(bot, chats, project_id, t))
        })
        .collect()
}

fn worker<'a>(
    bot: &Bot,
    chats: &[String],
    project_id: &str,
    store: &'a WorkspaceStore,
    id: &str,
) -> AppResult<&'a Thread> {
    let thread = store.thread(id)?;
    match is_worker(bot, chats, project_id, thread) {
        true => Ok(thread),
        false => Err(AppError::NotFound("Thread not found".into())),
    }
}

/// The last things said in a thread, oldest first.
fn last_messages(thread: &Thread) -> Vec<Value> {
    let said = thread.messages.iter().rev().filter_map(|m| {
        let role = match m.role {
            MessageRole::User => "user",
            MessageRole::Assistant => "assistant",
            _ => return None,
        };
        Some(json!({"role": role, "text": clip(&m.text)}))
    });
    let mut messages: Vec<Value> = said.take(READ_MESSAGES).collect();
    messages.reverse();
    messages
}

/// Another project's worktree is as one that doesn't exist.
fn own_worktree(project_id: &str, store: &WorkspaceStore, id: &str) -> AppResult<()> {
    match store.worktree(id)?.project_id == project_id {
        true => Ok(()),
        false => Err(AppError::NotFound("Worktree not found".into())),
    }
}

/// The automation, when every folder it runs in is of the project.
fn in_project(store: &AutomationStore, project_id: &str, id: &str) -> AppResult<Automation> {
    let automation = store.placed(id)?;
    let ours = automation.targets();
    match ours.iter().all(|t| t.project_id == project_id) {
        true => Ok(automation),
        false => Err(AppError::NotFound(
            "That automation no longer exists".into(),
        )),
    }
}

/// Whether one of those automations is Ready.
fn any_ready<'a>(
    store: &AutomationStore,
    ids: impl IntoIterator<Item = &'a String>,
) -> AppResult<bool> {
    for id in ids {
        if !store.get(id)?.paused {
            return Ok(true);
        }
    }
    Ok(false)
}

/// What may follow on the bot's say: the project's, and one newly added may not do more than the
/// bot does there.
fn check_new_links(
    store: &AutomationStore,
    project: &BotProject,
    links: &[String],
    had: &[String],
) -> AppResult<()> {
    for link in links {
        let automation = in_project(store, &project.project_id, link)?;
        if !had.contains(link) && automation.permission > project.permission {
            return Err(AppError::InvalidInput(format!(
                "\"{}\" has more permission than you have in this project, so the user has to \
                 link it",
                automation.name
            )));
        }
    }
    Ok(())
}

// The two below say what `fixConflictsMessage` in `src/lib/gitActions.ts` says, without the
// branch's name.

fn finish_message(operation: GitOperation) -> String {
    let operation = match operation {
        GitOperation::Merge => "merge",
        GitOperation::Rebase => "rebase",
    };
    format!(
        "Finish the {operation} in progress and fix its conflicts\n\
         Keep what both sides meant, and don't push."
    )
}

fn rebase_message(onto: &str) -> String {
    let fetch = match onto.starts_with("origin/") {
        true => "Fetch it first, keep",
        false => "Keep",
    };
    format!(
        "Rebase this branch onto {onto} and fix the conflicts\n\
         {fetch} what both sides meant, finish the rebase, and don't push."
    )
}

fn describe_pull(p: &PullRequest) -> Value {
    json!({
        "number": p.number,
        "title": p.title,
        "url": p.url,
        "state": p.state,
        "checks": p.checks,
        "mergeState": p.merge.as_ref().map(|m| m.state),
        "mergeReason": p.merge.as_ref().and_then(|m| m.reason.as_deref()),
        "headSha": p.head_sha,
    })
}

fn describe(a: &Automation) -> Value {
    json!({
        "id": a.id,
        "name": a.name,
        "prompt": a.prompt,
        "cron": a.cron,
        "timezone": a.timezone,
        "status": if a.paused { "draft" } else { "ready" },
        "links": a.links,
        "nextRunAt": a.next_run_at,
    })
}

fn clip(text: &str) -> String {
    match text.char_indices().nth(MAX_MESSAGE_LEN) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::workspace::new_message;

    #[test]
    fn a_run_of_the_users_does_not_take_a_chat_from_who_asked() {
        let said = |by: Option<&str>, run: Option<&str>| Message {
            bot_id: by.map(str::to_string),
            run: run.map(str::to_string),
            ..new_message(MessageRole::User, "go".into())
        };
        let asked = said(Some(ORCHESTRATOR), None);

        assert!(asked_by(
            &[asked.clone(), said(None, Some("r"))],
            ORCHESTRATOR
        ));
        assert!(!asked_by(&[asked, said(None, None)], ORCHESTRATOR));
    }

    #[test]
    fn how_work_ended_is_told_to_who_asked_for_it() {
        let told = |ran, onward, status, said| report(ran, onward, status, said, "Fix");
        let done = RunStatus::Completed;
        let to = |bot: &str, text: &str| Some((bot.to_string(), text.to_string()));

        assert_eq!(
            told(Ran::Worker("b"), false, done, Some("All good")),
            to("b", "Thread \"Fix\" finished.\n\nAll good")
        );
        assert_eq!(
            told(Ran::Chat("b"), true, done, Some("All good")),
            to(ORCHESTRATOR, "All good")
        );
        assert_eq!(told(Ran::Chat("b"), false, done, Some("All good")), None);
        assert_eq!(told(Ran::Chat(ORCHESTRATOR), true, done, Some("ok")), None);
        assert_eq!(told(Ran::Worker("b"), true, RunStatus::Stopped, None), None);
        assert_eq!(told(Ran::Chat("b"), true, RunStatus::Stopped, None), None);
        assert_eq!(
            told(
                Ran::Worker("b"),
                false,
                RunStatus::Failed,
                Some("No network")
            ),
            to("b", "Thread \"Fix\" failed: No network")
        );
        assert_eq!(
            told(Ran::Chat("b"), true, RunStatus::Failed, Some("No network")),
            to(ORCHESTRATOR, "Failed: No network")
        );
    }

    #[test]
    fn only_the_orchestrator_asks_for_another_bot_or_for_a_project() {
        let other = || Some("c".to_string());

        assert!(asked_for("b", other(), &Wanted::Ability).is_err());
        assert!(asked_for("b", None, &Wanted::Project).is_err());
        assert_eq!(asked_for("b", None, &Wanted::Ability).unwrap(), "b");
        assert!(asked_for(ORCHESTRATOR, None, &Wanted::Ability).is_err());
        assert!(asked_for(ORCHESTRATOR, None, &Wanted::Project).is_err());
        assert_eq!(
            asked_for(ORCHESTRATOR, None, &Wanted::Server).unwrap(),
            ORCHESTRATOR
        );
        assert_eq!(
            asked_for(ORCHESTRATOR, other(), &Wanted::Project).unwrap(),
            "c"
        );
    }
}
