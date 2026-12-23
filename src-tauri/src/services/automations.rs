//! The prompts that run on a schedule and what became of their runs, saved as `automations.json`
//! in the app data dir. Plain Rust, no Tauri types; the time is always given.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::error::{AppError, AppResult};
use crate::models::{Automation, AutomationInput, AutomationRun, RunStatus, RunTrigger};
use crate::services::schedule;
use crate::services::workspace::{new_id, MAX_PROMPT_LEN};

const MAX_NAME_LEN: usize = 60;
const MAX_RUNS: usize = 50;
/// The most of an answer or a failure a run keeps.
const MAX_DETAIL_LEN: usize = 280;
/// How late a scheduled run may still start, in ms.
const LATE_LIMIT: i64 = 5 * 60 * 1000;

const MISSED: &str = "Tiny Coder was closed or the Mac was asleep";
const STILL_GOING: &str = "The last run was still going";
pub const QUIT: &str = "Tiny Coder quit while it ran";

/// The saved automations, in the order they were created.
pub struct AutomationStore {
    file: PathBuf,
    automations: Mutex<Vec<Automation>>,
}

impl AutomationStore {
    /// Loads them from `file`, starting with none when it does not exist yet. A run that still
    /// says it runs was cut by a quit or a crash.
    pub fn load(file: PathBuf, now: i64) -> AppResult<Self> {
        let mut automations: Vec<Automation> = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("automations file is corrupt, starting over: {e}");
                Vec::new()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        for run in automations.iter_mut().flat_map(|a| &mut a.runs) {
            if run.status == RunStatus::Running {
                run.status = RunStatus::Stopped;
                run.ended_at = Some(now);
                run.detail = Some(QUIT.into());
            }
        }
        Ok(Self {
            file,
            automations: Mutex::new(automations),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Vec<Automation>> {
        // The list is only replaced whole, so a poisoned lock still holds a good one.
        self.automations.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Changes a copy of the list, which takes its place only once it is on disk.
    fn change<T>(&self, edit: impl FnOnce(&mut Vec<Automation>) -> AppResult<T>) -> AppResult<T> {
        let mut automations = self.lock();
        let mut next = automations.clone();
        let out = edit(&mut next)?;
        if next != *automations {
            write(&self.file, &next)?;
            *automations = next;
        }
        Ok(out)
    }

    pub fn list(&self) -> Vec<Automation> {
        self.lock().clone()
    }

    pub fn get(&self, id: &str) -> AppResult<Automation> {
        let found = self.lock().iter().find(|a| a.id == id).cloned();
        found.ok_or_else(unknown)
    }

    /// Creates an automation when there is no `id`, else changes that one, which keeps its
    /// history and stays paused if it was.
    pub fn save(
        &self,
        id: Option<&str>,
        input: AutomationInput,
        now: i64,
    ) -> AppResult<Automation> {
        let name = clean_name(&input.name)?;
        let prompt = clean_prompt(&input.prompt)?;
        let cron = input.cron.trim().to_string();
        schedule::validate(&cron, &input.timezone)?;
        self.change(|list| {
            let old = match id {
                Some(id) => Some(list.iter().find(|a| a.id == id).ok_or_else(unknown)?),
                None => None,
            };
            // The first run may have made the thread while the form was open.
            let kept = old
                .filter(|a| a.project_id == input.project_id && a.worktree_id == input.worktree_id)
                .and_then(|a| a.thread_id.clone());
            let paused = old.is_some_and(|a| a.paused);
            let automation = Automation {
                id: old.map_or_else(new_id, |a| a.id.clone()),
                name,
                prompt,
                next_run_at: match paused {
                    true => None,
                    false => schedule::next_after(&cron, &input.timezone, now),
                },
                cron,
                timezone: input.timezone,
                project_id: input.project_id,
                worktree_id: input.worktree_id,
                reuse_thread: input.reuse_thread,
                thread_id: input.thread_id.or(kept).filter(|_| input.reuse_thread),
                model: input.model,
                effort: input.effort,
                permission: input.permission,
                notify: input.notify,
                paused,
                created_at: old.map_or(now, |a| a.created_at),
                updated_at: now,
                runs: old.map_or_else(Vec::new, |a| a.runs.clone()),
            };
            match id {
                Some(id) => *find(list, id)? = automation.clone(),
                None => list.push(automation.clone()),
            }
            Ok(automation)
        })
    }

    /// Returns what was deleted, so its running turn can be stopped.
    pub fn delete(&self, id: &str) -> AppResult<Automation> {
        self.change(|list| {
            let at = list.iter().position(|a| a.id == id).ok_or_else(unknown)?;
            Ok(list.remove(at))
        })
    }

    /// Resuming counts from `now`: what passed while paused is not missed.
    pub fn set_paused(&self, id: &str, paused: bool, now: i64) -> AppResult<Automation> {
        self.change(|list| {
            let a = find(list, id)?;
            a.paused = paused;
            a.next_run_at = match paused {
                true => None,
                false => schedule::next_after(&a.cron, &a.timezone, now),
            };
            a.updated_at = now;
            Ok(a.clone())
        })
    }

    /// When the next run is due.
    pub fn next_due(&self) -> Option<i64> {
        self.lock().iter().filter_map(|a| a.next_run_at).min()
    }

    /// Records what is due at `now` and moves each schedule on, in one write, so a crash can't
    /// run it twice. However many times passed, there is one run. Returns each automation's id
    /// with its new run: the `Running` ones are to be started.
    pub fn take_due(&self, now: i64) -> AppResult<Vec<(String, AutomationRun)>> {
        self.change(|list| {
            let mut taken = Vec::new();
            for a in list.iter_mut() {
                let Some(due) = a.next_run_at.filter(|due| !a.paused && *due <= now) else {
                    continue;
                };
                let (status, detail) = if now - due > LATE_LIMIT {
                    (RunStatus::Missed, Some(MISSED))
                } else if is_running(a) {
                    (RunStatus::Skipped, Some(STILL_GOING))
                } else {
                    (RunStatus::Running, None)
                };
                let run = AutomationRun {
                    status,
                    ended_at: (status != RunStatus::Running).then_some(now),
                    detail: detail.map(str::to_string),
                    ..new_run(RunTrigger::Schedule, Some(due), now)
                };
                push_run(a, run.clone());
                a.next_run_at = schedule::next_after(&a.cron, &a.timezone, now);
                taken.push((a.id.clone(), run));
            }
            Ok(taken)
        })
    }

    /// Starts a run the user asked for. The schedule does not move.
    pub fn start_manual(&self, id: &str, now: i64) -> AppResult<(Automation, AutomationRun)> {
        self.change(|list| {
            let a = find(list, id)?;
            if is_running(a) {
                return Err(invalid("It is already running"));
            }
            let run = new_run(RunTrigger::Manual, None, now);
            push_run(a, run.clone());
            Ok((a.clone(), run))
        })
    }

    /// Notes the thread a run goes on in, which later runs continue when it reuses one and its
    /// folder is still `of`'s. `false` when the run is gone: its automation was deleted.
    pub fn set_thread(&self, of: &Automation, run_id: &str, thread_id: &str) -> AppResult<bool> {
        self.change(|list| {
            let Some(a) = list.iter_mut().find(|a| a.id == of.id) else {
                return Ok(false);
            };
            let Some(run) = a.runs.iter_mut().find(|r| r.id == run_id) else {
                return Ok(false);
            };
            run.thread_id = Some(thread_id.to_string());
            let same = a.project_id == of.project_id && a.worktree_id == of.worktree_id;
            if a.reuse_thread && same {
                a.thread_id = Some(thread_id.to_string());
            }
            Ok(true)
        })
    }

    /// Ends a run. Nothing happens when its automation was deleted meanwhile.
    pub fn finish_run(
        &self,
        id: &str,
        run_id: &str,
        status: RunStatus,
        detail: Option<&str>,
        now: i64,
    ) -> AppResult<()> {
        self.change(|list| {
            let run = list
                .iter_mut()
                .find(|a| a.id == id)
                .and_then(|a| a.runs.iter_mut().find(|r| r.id == run_id));
            if let Some(run) = run {
                run.status = status;
                run.ended_at = Some(now);
                run.detail = detail.and_then(clip);
            }
            Ok(())
        })
    }

    /// Deletes the automations of a removed project and returns them.
    pub fn forget_project(&self, project_id: &str) -> AppResult<Vec<Automation>> {
        self.change(|list| {
            let (gone, kept) = std::mem::take(list)
                .into_iter()
                .partition(|a| a.project_id == project_id);
            *list = kept;
            Ok(gone)
        })
    }

    /// Pauses the automations of a removed worktree and returns them.
    pub fn forget_worktree(&self, worktree_id: &str) -> AppResult<Vec<Automation>> {
        self.change(|list| {
            let mut paused = Vec::new();
            for a in list.iter_mut() {
                if a.worktree_id.as_deref() == Some(worktree_id) {
                    a.paused = true;
                    a.next_run_at = None;
                    paused.push(a.clone());
                }
            }
            Ok(paused)
        })
    }
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn write(file: &Path, automations: &[Automation]) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec(automations)?)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

fn find<'a>(list: &'a mut [Automation], id: &str) -> AppResult<&'a mut Automation> {
    list.iter_mut().find(|a| a.id == id).ok_or_else(unknown)
}

pub fn is_running(automation: &Automation) -> bool {
    automation
        .runs
        .iter()
        .any(|r| r.status == RunStatus::Running)
}

fn new_run(trigger: RunTrigger, scheduled_at: Option<i64>, now: i64) -> AutomationRun {
    AutomationRun {
        id: new_id(),
        trigger,
        status: RunStatus::Running,
        scheduled_at,
        started_at: now,
        ended_at: None,
        thread_id: None,
        detail: None,
    }
}

/// Adds the newest run and drops the oldest ones past the limit, but never a running one.
fn push_run(automation: &mut Automation, run: AutomationRun) {
    automation.runs.insert(0, run);
    let mut seen = 0;
    automation.runs.retain(|r| {
        seen += 1;
        seen <= MAX_RUNS || r.status == RunStatus::Running
    });
}

/// The start of `text`; `None` when it is blank.
fn clip(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    Some(match text.char_indices().nth(MAX_DETAIL_LEN) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    })
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn unknown() -> AppError {
    AppError::NotFound("That automation no longer exists".into())
}

fn clean_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        Err(invalid("Enter a name"))
    } else if name.chars().any(char::is_control) {
        Err(invalid("Use one line for the name"))
    } else if name.chars().count() > MAX_NAME_LEN {
        Err(invalid("Keep the name to 60 characters"))
    } else {
        Ok(name.to_string())
    }
}

fn clean_prompt(prompt: &str) -> AppResult<String> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        Err(invalid("Write a prompt"))
    } else if prompt.len() > MAX_PROMPT_LEN {
        Err(invalid("That prompt is too long"))
    } else {
        Ok(prompt.to_string())
    }
}
