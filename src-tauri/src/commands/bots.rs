use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use super::workspace::check_effort;
use crate::error::{AppError, AppResult};
use crate::models::{ActivityEvent, Bot, BotChat, BotInput, ThreadSummary};
use crate::project_watch::{self, ProjectWatch};
use crate::services::bots::Bots;
use crate::services::mcp;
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
    bots: State<'_, Arc<Bots>>,
    workspace: State<'_, WorkspaceState>,
    providers: State<'_, Arc<Providers>>,
) -> AppResult<BotChat> {
    let old = id.as_deref().map(|id| bots.store.get(id)).transpose()?;
    // Its own model stays accepted after it leaves the list.
    let saved = old.as_ref().map(|b| b.model.as_str());
    let provider = providers.check_model(&input.model, &[saved])?;
    check_effort(&input.effort)?;
    if !mcp::supported(provider) {
        return Err(AppError::InvalidInput(
            "Bots need Claude or OpenAI: Cursor can't use the app's tools".into(),
        ));
    }
    {
        let store = workspace.lock()?;
        for project in &input.projects {
            store.project(&project.project_id)?;
        }
    }
    let had = bots.store.list();
    let seen = bots.activity.last_id();
    let bot = bots.store.save(id.as_deref(), input, now_millis(), seen)?;
    for project in &bot.projects {
        // First seen now, so only what changes from here on is told.
        if !had.iter().any(|b| b.project(&project.project_id).is_some()) {
            project_watch::nudge_project(&app, &project.project_id);
        }
    }
    let thread = match (old.as_ref(), bot.thread_id.as_deref()) {
        (Some(old), Some(id)) => update_chat(&mut *workspace.lock()?, old, &bot, id)?,
        _ => None,
    };
    Ok(BotChat { bot, thread })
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
    let mut thread = None;
    let bot = bots.store.chat(&id, |bot| {
        let mut store = workspace.lock()?;
        let old = bot
            .thread_id
            .as_deref()
            .and_then(|id| store.thread(id).ok());
        let kept = old.filter(|t| bot.project(&t.project_id).is_some());
        let kept = kept.map(ThreadSummary::from);
        let left = old.map(|t| t.id.clone()).filter(|_| kept.is_none());
        let chat = match kept {
            Some(kept) => kept,
            None => {
                let home = bot
                    .projects
                    .first()
                    .ok_or_else(|| AppError::InvalidInput("Give the bot a project first".into()))?;
                let made = store.create_bot_thread(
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
                made
            }
        };
        let thread_id = chat.id.clone();
        thread = Some(chat);
        Ok(thread_id)
    })?;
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
