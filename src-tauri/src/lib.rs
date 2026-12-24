mod bot_tools;
mod commands;
mod error;
mod models;
mod project_watch;
mod scheduler;
mod services;
mod state;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Manager, RunEvent};

use bot_tools::AppTools;
use models::Provider;
use project_watch::ProjectWatch;
use scheduler::Scheduler;
use services::activity::ActivityLog;
use services::agent::{Agent, CliAgent, MeteredAgent};
use services::attachments::AttachmentStore;
use services::automations::AutomationStore;
use services::bot_server::BotServer;
use services::bots::{BotStore, Bots, Folder};
use services::builtin_skills::{BuiltinSkillCatalog, BuiltinSkills};
use services::claude::ClaudeCli;
use services::codex::CodexCli;
use services::connector::Connectors;
use services::cursor::CursorCli;
use services::custom_actions::{CustomActionStore, RunningActions};
use services::fonts::FontCatalog;
use services::github::{self, Github};
use services::gitlab::Gitlab;
use services::link_info::{GithubLinkInfo, Links};
use services::mcp::Mcp;
use services::model_catalog::ModelCatalog;
use services::profile::ProfileStore;
use services::provider::{ProviderEntry, Providers};
use services::pulls::Pulls;
use services::pulls_router::RoutedPullRequests;
use services::secrets::Keychain;
use services::terminal::TerminalManager;
use services::turns::TurnRegistry;
use services::usage::UsageStore;
use services::watcher::GitWatcher;
use services::workspace::{now_millis, WorkspaceStore};
use services::{claude_models, codex, cursor, git};
use state::{ProfileState, WorkspaceState, WorktreesDir};

/// How long quitting waits at most for running turns and custom actions: what a stopped agent gets
/// to end, and to be saved. It goes on as soon as all of them are.
const QUIT_LIMIT: Duration = Duration::from_secs(6);

/// How long the list of installed fonts is served before the folders are read again.
const FONTS_MAX_AGE: Duration = Duration::from_secs(60);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let store = WorkspaceStore::load(data_dir.join("workspace.json"))?;
            app.manage(WorkspaceState(Mutex::new(store)));
            let home = app.path().home_dir()?;
            let worktrees = home.join(".tiny-coder").join("worktrees");
            app.manage(WorktreesDir(worktrees.clone()));
            std::thread::spawn(move || git::sweep_removed(&worktrees));
            let profile = ProfileStore::load(data_dir.join("profile.json"))?;
            let legacy_github = profile.get().github_login;
            app.manage(ProfileState(Mutex::new(profile)));
            app.manage(Arc::new(AttachmentStore::new(data_dir.join("attachments"))));
            app.manage(Links(Arc::new(GithubLinkInfo::default())));
            let secrets = Arc::new(Keychain::default());
            let github = Arc::new(Github::load(
                data_dir.join("github.json"),
                secrets.clone(),
                legacy_github,
            ));
            github::install(github.clone());
            let gitlab = Arc::new(Gitlab::load(
                data_dir.join("gitlab.json"),
                secrets.clone(),
            ));
            app.manage(gitlab.clone());
            app.manage(Arc::new(Mcp::load(data_dir.join("mcp.json"), secrets)));
            app.manage(Connectors {
                github,
                gitlab: gitlab.clone(),
            });
            app.manage(Pulls(Arc::new(RoutedPullRequests::new(gitlab))));
            app.manage(TerminalManager::with_suggestions(data_dir.join("zsh")));
            app.manage(Arc::new(GitWatcher::default()));
            app.manage(Arc::new(FontCatalog::new(FONTS_MAX_AGE)));
            app.manage(TurnRegistry::default());
            let actions = CustomActionStore::load(data_dir.join("custom-actions.json"))?;
            app.manage(Arc::new(actions));
            app.manage(Arc::new(RunningActions::default()));
            let claude = Arc::new(ClaudeCli);
            let openai = Arc::new(CodexCli);
            let cursor = Arc::new(CursorCli::new(data_dir.join("cursor")));
            app.manage(Arc::new(BuiltinSkills::new(
                BuiltinSkillCatalog::load(claude.clone(), data_dir.join("claude-skills.json")),
                BuiltinSkillCatalog::load(openai.clone(), data_dir.join("openai-skills.json")),
                BuiltinSkillCatalog::load(cursor.clone(), data_dir.join("cursor-skills.json")),
            )));
            let models = |provider, file, fallback| {
                ModelCatalog::load(provider, data_dir.join(file), fallback)
            };
            let providers = Arc::new(Providers {
                claude: ProviderEntry::new(
                    claude,
                    models(Provider::Claude, "models.json", claude_models::fallback()),
                ),
                openai: ProviderEntry::new(
                    openai,
                    models(Provider::OpenAi, "openai-models.json", codex::fallback()),
                ),
                cursor: ProviderEntry::new(
                    cursor,
                    models(Provider::Cursor, "cursor-models.json", cursor::fallback()),
                ),
            });
            app.manage(providers.clone());
            let usage = Arc::new(UsageStore::load(data_dir.join("usage.json"))?);
            app.manage(usage.clone());
            let agent = MeteredAgent::new(CliAgent::new(providers), usage);
            app.manage(Agent(Arc::new(agent)));
            let automations =
                AutomationStore::load(data_dir.join("automations.json"), now_millis())?;
            app.manage(Arc::new(automations));
            app.manage(Scheduler::default());
            app.manage(ProjectWatch::default());
            let tools = Arc::new(AppTools::new(app.handle().clone()));
            let store = BotStore::load(data_dir.join("bots.json"))?;
            let activity = ActivityLog::load(data_dir.join("activity.json"))?;
            activity.start_after(store.list().iter().map(|b| b.seen).max().unwrap_or(0));
            app.manage(Arc::new(Bots {
                store,
                server: Arc::new(BotServer::new(data_dir.join("bot-tools"), tools)),
                activity,
                orchestrator_folder: Folder::new(data_dir.join("bots").join("orchestrator")),
            }));
            // Last: both read what is managed above, and a due run starts at once.
            project_watch::start(app.handle().clone());
            scheduler::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::workspace::get_workspace,
            commands::workspace::open_project,
            commands::workspace::remove_project,
            commands::workspace::create_thread,
            commands::workspace::prepare_worktree,
            commands::workspace::create_worktree,
            commands::workspace::remove_worktree,
            commands::workspace::rename_branch,
            commands::workspace::delete_branch,
            commands::workspace::rename_thread,
            commands::workspace::delete_thread,
            commands::workspace::get_thread_messages,
            commands::workspace::set_thread_model,
            commands::workspace::set_thread_effort,
            commands::workspace::set_thread_permission,
            commands::workspace::clean_thread,
            commands::workspace::summarize_thread,
            commands::workspace::preview_attachment,
            commands::workspace::pick_attachments,
            commands::workspace::stop_turn,
            commands::workspace::pause_run,
            commands::workspace::send_message,
            commands::workspace::run_parallel,
            commands::automations::list_automations,
            commands::automations::save_automation,
            commands::automations::list_registered_templates,
            commands::automations::register_automation_template,
            commands::automations::link_automation_template,
            commands::automations::delete_automation,
            commands::automations::set_automation_paused,
            commands::automations::set_automation_links,
            commands::automations::run_automation,
            commands::automations::automations_watch,
            commands::bots::list_bots,
            commands::bots::save_bot,
            commands::bots::open_bot,
            commands::bots::delete_bot,
            commands::bots::open_orchestrator,
            commands::bots::answer_bot_request,
            commands::bots::list_activity,
            commands::bots::activity_watch,
            commands::ai::list_models,
            commands::ai::refresh_models,
            commands::ai::get_usage,
            commands::ai::get_plan_usage,
            commands::ai::provider_status,
            commands::ai::provider_login,
            commands::ai::provider_cancel_login,
            commands::ai::provider_logout,
            commands::ai::link_info,
            commands::ai::open_link,
            commands::profile::get_profile,
            commands::profile::update_profile,
            commands::connectors::connector_status,
            commands::connectors::connector_connect_token,
            commands::connectors::connector_connect_cli,
            commands::connectors::connector_sign_in_start,
            commands::connectors::connector_sign_in_wait,
            commands::connectors::connector_sign_in_cancel,
            commands::connectors::connector_sign_in_open,
            commands::connectors::connector_open_token_page,
            commands::connectors::connector_disconnect,
            commands::mcp::mcp_servers,
            commands::mcp::mcp_connect_key,
            commands::mcp::mcp_connect_google,
            commands::mcp::mcp_cancel_google,
            commands::mcp::mcp_add,
            commands::mcp::mcp_check,
            commands::mcp::mcp_remove,
            commands::custom_actions::list_custom_actions,
            commands::custom_actions::save_custom_action,
            commands::custom_actions::delete_custom_action,
            commands::custom_actions::run_custom_action,
            commands::custom_actions::stop_custom_action,
            commands::git::git_overview,
            commands::git::git_snapshot,
            commands::git::git_watch,
            commands::git::git_unwatch,
            commands::git::git_pull_requests,
            commands::git::git_merged_pull,
            commands::git::git_pull_request_plan,
            commands::git::git_branch_changes,
            commands::git::git_create_pull_request,
            commands::git::git_pull_request_details,
            commands::git::git_pull_request_commits,
            commands::git::git_commit_diff,
            commands::git::git_pull_request_options,
            commands::git::git_edit_pull_request,
            commands::git::git_set_pull_request_field,
            commands::git::git_conversation,
            commands::git::git_comment,
            commands::git::git_resolve_thread,
            commands::git::git_pull_request_action,
            commands::git::git_merge_pull_request,
            commands::git::git_pipelines,
            commands::git::git_pipeline,
            commands::git::git_run_action,
            commands::git::git_switch_branch,
            commands::git::git_create_branch,
            commands::git::git_commit,
            commands::git::git_pull,
            commands::git::git_sync_default,
            commands::git::git_push,
            commands::git::git_force_push,
            commands::git::git_rebase,
            commands::git::git_discard_file,
            commands::files::list_dir,
            commands::files::read_file,
            commands::files::reveal_in_finder,
            commands::files::write_file,
            commands::files::create_file,
            commands::files::create_folder,
            commands::files::rename_path,
            commands::files::delete_path,
            commands::fonts::list_fonts,
            commands::search::search_files,
            commands::search::search_text,
            commands::search::locate_files,
            commands::search::find_definition,
            commands::skills::list_skills,
            commands::skills::refresh_skills,
            commands::skills::read_skill,
            commands::terminal::terminal_open,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tiny-coder");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // At the same time: both wait for processes that may take seconds to end.
            std::thread::scope(|scope| {
                scope.spawn(|| handle.state::<Arc<Providers>>().end_logins());
                scope.spawn(|| handle.state::<Arc<RunningActions>>().stop_all(QUIT_LIMIT));
                handle.state::<TurnRegistry>().stop_all(QUIT_LIMIT);
            });
            handle.state::<TerminalManager>().close_all();
        }
    });
}
