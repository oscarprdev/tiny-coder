use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use super::workspace::check_effort;
use crate::error::{AppError, AppResult};
use crate::models::{ActivityEvent, Bot, BotChat, BotInput, ThreadSummary};
use crate::project_watch::{self, ProjectWatch};
use crate::services::bots::{Bots, ORCHESTRATOR};
use crate::services::connector::ConnectionState;
use crate::services::mcp::{self, Mcp};
use crate::services::provider::Providers;
use crate::services::workspace::{now_millis, WorkspaceStore};
use crate::state::WorkspaceState;

#[tauri::command]
pub async fn list_bots(bots: State<'_, Arc<Bots>>) -> AppResult<Vec<Bot>> {
    Ok(bots.store.list())
}

/// Creates a bot when there is no `id`, else changes that one and its chat, if it has one.
#[tauri::command]
pub async fn save_bot(
    id: Option<String>,
    input: BotInput,
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<BotChat> {
    let (old, bot) = save(&app, id.as_deref(), input)?;
    let thread = match old.as_ref() {
        Some(old) => changed_chat(&workspace, old, &bot)?,
        None => None,
    };
    Ok(BotChat { bot, thread })
}

/// What saving a bot checks and does, for the form and for a bot that creates one. Returns it as it
/// was and as it is.
pub(crate) fn save(
    app: &AppHandle,
    id: Option<&str>,
    mut input: BotInput,
) -> AppResult<(Option<Bot>, Bot)> {
    // An old draft must not bring back a server that was removed or disconnected meanwhile.
    let servers = app.state::<Arc<Mcp>>().list().servers;
    let known = |id: &String| {
        let server = servers.iter().find(|s| s.id == *id);
        server.is_some_and(|s| s.state != ConnectionState::Disconnected)
    };
    input.servers.retain(known);
    let bots = app.state::<Arc<Bots>>();
    let old = id.map(|id| bots.store.get(id)).transpose()?;
    // Its own model stays accepted after it leaves the list.
    let saved = old.as_ref().map(|b| b.model.as_str());
    check_agent(
        &app.state::<Arc<Providers>>(),
        &input.model,
        saved,
        &input.effort,
    )?;
    {
        let workspace = app.state::<WorkspaceState>();
        let store = workspace.lock()?;
        for project in &input.projects {
            store.project(&project.project_id)?;
        }
    }
    let had = bots.store.list();
    let seen = bots.activity.last_id();
    let bot = bots.store.save(id, input, now_millis(), seen)?;
    watch_new(app, &had, &bot);
    Ok((old, bot))
}

/// Whether bots can run with that model and effort.
fn check_agent(
    providers: &Providers,
    model: &str,
    saved: Option<&str>,
    effort: &str,
) -> AppResult<()> {
    let provider = providers.check_model(model, &[saved])?;
    check_effort(effort)?;
    match mcp::supported(provider) {
        true => Ok(()),
        false => Err(AppError::InvalidInput(
            "Bots need Claude or OpenAI: Cursor can't use the app's tools".into(),
        )),
    }
}

/// The projects no bot had are first seen now, so only what changes from here on is told.
fn watch_new(app: &AppHandle, had: &[Bot], bot: &Bot) {
    for project in &bot.projects {
        if !had.iter().any(|b| b.project(&project.project_id).is_some()) {
            project_watch::nudge_project(app, &project.project_id);
        }
    }
}

fn changed_chat(
    workspace: &WorkspaceState,
    old: &Bot,
    bot: &Bot,
) -> AppResult<Option<ThreadSummary>> {
    match bot.thread_id.as_deref() {
        Some(id) => update_chat(&mut *workspace.lock()?, old, bot, id),
        None => Ok(None),
    }
}

/// Changes in the chat only what this save changed in the bot, so what the user picked in the chat
/// stays. `None` when it was deleted.
fn update_chat(
    store: &mut WorkspaceStore,
    old: &Bot,
    bot: &Bot,
    thread_id: &str,
) -> AppResult<Option<ThreadSummary>> {
    let Ok(thread) = store.thread(thread_id) else {
        return Ok(None);
    };
    let project_id = thread.project_id.clone();
    if old.name != bot.name {
        store.rename_thread(thread_id, &bot.name)?;
    }
    if old.model != bot.model {
        store.set_thread_model(thread_id, &bot.model)?;
    }
    if old.effort != bot.effort {
        store.set_thread_effort(thread_id, &bot.effort)?;
    }
    // In a project that is no longer the bot's, the next open makes another.
    if let Some(policy) = bot.project(&project_id) {
        if old.project(&project_id).map(|p| p.permission) != Some(policy.permission) {
            store.set_thread_permission(thread_id, policy.permission)?;
        }
    }
    Ok(Some(ThreadSummary::from(store.thread(thread_id)?)))
}

/// The bot with its chat, made when it has none, it was deleted or its project is no longer the
/// bot's.
#[tauri::command]
pub async fn open_bot(
    id: String,
    bots: State<'_, Arc<Bots>>,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<BotChat> {
    let (bot, thread, _) = open_chat(&bots, &workspace, &id)?;
    Ok(BotChat {
        bot,
        thread: Some(thread),
    })
}

/// The orchestrator and its chat, both made if they aren't there.
#[tauri::command]
pub async fn open_orchestrator(
    model: String,
    effort: String,
    bots: State<'_, Arc<Bots>>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<BotChat> {
    if bots.store.get(ORCHESTRATOR).is_err() {
        check_agent(&providers, &model, None, &effort)?;
        let seen = bots.activity.last_id();
        bots.store
            .create_orchestrator(&model, &effort, now_millis(), seen)?;
    }
    open_bot(ORCHESTRATOR.into(), bots, workspace).await
}

/// The bot, its chat and whether the chat was made just now.
pub(crate) fn open_chat(
    bots: &Bots,
    workspace: &WorkspaceState,
    id: &str,
) -> AppResult<(Bot, ThreadSummary, bool)> {
    let mut opened = None;
    let bot = bots.store.chat(id, |bot| {
        let mut store = workspace.lock()?;
        let own = bot.id == ORCHESTRATOR;
        let old = bot
            .thread_id
            .as_deref()
            .and_then(|id| store.thread(id).ok());
        let kept = old.filter(|t| match own {
            true => t.project_id.is_empty(),
            false => bot.project(&t.project_id).is_some(),
        });
        let kept = kept.map(ThreadSummary::from);
        let left = old.map(|t| t.id.clone()).filter(|_| kept.is_none());
        let made = kept.is_none();
        let chat = match kept {
            Some(kept) => kept,
            None if own => {
                store.create_orchestrator_thread(&bot.id, &bot.name, &bot.model, &bot.effort)?
            }
            None => {
                let home = bot
                    .projects
                    .first()
                    .ok_or_else(|| AppError::InvalidInput("Give the bot a project first".into()))?;
                let chat = store.create_bot_thread(
                    &home.project_id,
                    None,
                    &bot.id,
                    Some(&bot.name),
                    &bot.model,
                    &bot.effort,
                    home.permission,
                )?;
                // Otherwise the conversation left behind would pass for a worker thread.
                if let Some(left) = left {
                    store.release_bot_thread(&left)?;
                }
                chat
            }
        };
        let thread_id = chat.id.clone();
        opened = Some((chat, made));
        Ok(thread_id)
    })?;
    let (chat, made) = opened.ok_or_else(|| AppError::internal("a bot's chat wasn't opened"))?;
    Ok((bot, chat, made))
}

/// Gives the bot what was asked for it, or drops the request.
#[tauri::command]
pub async fn answer_bot_request(
    bot_id: String,
    request_id: String,
    allow: bool,
    app: AppHandle,
    bots: State<'_, Arc<Bots>>,
    workspace: State<'_, WorkspaceState>,
) -> AppResult<BotChat> {
    let had = bots.store.list();
    let (old, bot) = bots.store.answer(&bot_id, &request_id, allow)?;
    watch_new(&app, &had, &bot);
    let thread = changed_chat(&workspace, &old, &bot)?;
    Ok(BotChat { bot, thread })
}

/// Only the bot: the webview deletes its chat, and what it made stays the user's.
#[tauri::command]
pub async fn delete_bot(id: String, bots: State<'_, Arc<Bots>>) -> AppResult<()> {
    bots.store.delete(&id)
}

/// The project's events, oldest first.
#[tauri::command]
pub async fn list_activity(
    project_id: String,
    bots: State<'_, Arc<Bots>>,
) -> AppResult<Vec<ActivityEvent>> {
    Ok(bots.activity.since(&project_id, 0))
}

/// Says on `on_event` what happens from now on, until the next watch.
#[tauri::command]
pub async fn activity_watch(
    on_event: Channel<ActivityEvent>,
    watch: State<'_, ProjectWatch>,
) -> AppResult<()> {
    watch.watch(on_event);
    Ok(())
}
