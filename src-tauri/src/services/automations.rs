//! The prompts that run on a schedule and what became of their runs, saved as `automations.json`
//! in the app data dir. Plain Rust, no Tauri types; the time is always given.

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::models::{
    Automation, AutomationBranch, AutomationInput, AutomationRun, AutomationTarget, RunStatus, RunTrigger,
};
use crate::services::schedule;
use crate::services::workspace::{new_id, MAX_PROMPT_LEN};

const MAX_NAME_LEN: usize = 60;
const MAX_TEMPLATE_LEN: usize = 32;
/// Beside the automations, in a file of its own so builds from before it still read theirs.
const REGISTERED_FILE: &str = "automation-templates.json";
const MAX_RUNS: usize = 50;
/// The most automations one can be followed by.
const MAX_LINKS: usize = 10;
/// The most of an answer or a failure a run keeps.
const MAX_DETAIL_LEN: usize = 280;
/// How late a scheduled run may still start, in ms.
const LATE_LIMIT: i64 = 5 * 60 * 1000;

const MISSED: &str = "Tiny Coder was closed or the Mac was asleep";
const STILL_GOING: &str = "The last run was still going";
pub const THREAD_BUSY: &str = "Its thread was busy";
pub const QUIT: &str = "Tiny Coder quit while it ran";

/// What removing a folder did to the automations.
#[derive(Default)]
pub struct Forgotten {
    /// Left with no folder, so deleted.
    pub removed: Vec<Automation>,
    /// Still there, with a folder less or made a draft.
    pub changed: Vec<Automation>,
    /// The threads of the runs going in the removed folder, of those still there.
    pub stopped: Vec<String>,
}

/// The saved automations, in the order they were created.
pub struct AutomationStore {
    file: PathBuf,
    automations: Mutex<Vec<Automation>>,
    /// The templates ever registered, those of deleted automations too. `None` when the file
    /// can't be read: then none is registered. Only locked while `automations` is.
    registered: Mutex<Option<BTreeSet<String>>>,
    /// The runs `load` found cut, as automation and run ids, until they are told.
    cut: Mutex<Vec<(String, String)>>,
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
        let mut cut = Vec::new();
        for automation in &mut automations {
            for run in &mut automation.runs {
                if run.status == RunStatus::Running {
                    run.status = RunStatus::Stopped;
                    run.ended_at = Some(now);
                    run.detail = Some(QUIT.into());
                    cut.push((automation.id.clone(), run.id.clone()));
                }
            }
        }
        // Saved at once, so the next launch doesn't find and tell them again.
        if !cut.is_empty() {
            if let Err(e) = write(&file, &automations) {
                log::error!("could not save the runs that were cut: {e}");
            }
        }
        let registered = read_registered(&file.with_file_name(REGISTERED_FILE))?;
        Ok(Self {
            file,
            automations: Mutex::new(automations),
            registered: Mutex::new(registered),
            cut: Mutex::new(cut),
        })
    }

    /// The runs cut before this launch, once.
    pub fn take_cut(&self) -> Vec<(String, String)> {
        // Only taken whole.
        std::mem::take(&mut *self.cut.lock().unwrap_or_else(|e| e.into_inner()))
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
        if next.len() < automations.len() {
            unlink_removed(&mut next);
        }
        if next != *automations {
            // Before one can be taken out, so its template is not forgotten with it.
            self.remember(&automations)?;
            write(&self.file, &next)?;
            *automations = next;
            // A new one says its template itself until this is written.
            if let Err(e) = self.remember(&automations) {
                log::error!("could not write the registered templates: {e}");
            }
        }
        Ok(out)
    }

    fn registered(&self) -> MutexGuard<'_, Option<BTreeSet<String>>> {
        self.registered.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Writes down the templates of `automations` that are not yet.
    fn remember(&self, automations: &[Automation]) -> AppResult<()> {
        let mut registered = self.registered();
        let Some(known) = registered.as_ref() else {
            return Ok(());
        };
        let mut next = known.clone();
        next.extend(automations.iter().filter_map(|a| a.template.clone()));
        if next != *known {
            write(&self.file.with_file_name(REGISTERED_FILE), &next)?;
            *registered = Some(next);
        }
        Ok(())
    }

    /// Every template that was ever registered, in order.
    pub fn registered_templates(&self) -> Vec<String> {
        let automations = self.lock();
        let mut all = self.registered().clone().unwrap_or_default();
        all.extend(automations.iter().filter_map(|a| a.template.clone()));
        all.into_iter().collect()
    }

    pub fn list(&self) -> Vec<Automation> {
        self.lock().clone()
    }

    pub fn get(&self, id: &str) -> AppResult<Automation> {
        let found = self.lock().iter().find(|a| a.id == id).cloned();
        found.ok_or_else(unknown)
    }

    /// The automation as it runs: a linked one in its workflow's place, see `placed`.
    pub fn placed(&self, id: &str) -> AppResult<Automation> {
        let list = self.lock();
        let found = list.iter().find(|a| a.id == id).ok_or_else(unknown)?;
        Ok(placed(&list, found))
    }

    /// Whether it runs where the workflow it is linked in does, not in its own folders.
    pub fn is_linked(&self, id: &str) -> bool {
        root_of(&self.lock(), id).is_some()
    }

    /// Creates an automation when there is no `id`, else changes that one, which keeps its
    /// history and its status, whatever `input` says of it, and a linked one its own place too.
    pub fn save(
        &self,
        id: Option<&str>,
        input: AutomationInput,
        now: i64,
    ) -> AppResult<Automation> {
        let saved = self.write_one(id, input, None, now)?;
        saved.ok_or_else(unknown)
    }

    /// Gives `template` to the automation that has its `prompt` and says none, as one saved by
    /// an earlier build. Returns it; nothing else of it changes.
    pub fn link_template(&self, template: &str, prompt: &str) -> AppResult<Option<Automation>> {
        check_template(template)?;
        self.change(|list| Ok(link(list, template, prompt)))
    }

    /// Makes a built-in template an automation, once ever: `None` when it was before, whatever
    /// became of that one. It is a draft, for the user to mark as ready.
    pub fn register_template(
        &self,
        template: &str,
        input: AutomationInput,
        now: i64,
    ) -> AppResult<Option<Automation>> {
        check_template(template)?;
        self.write_one(None, input, Some(template), now)
    }

    fn write_one(
        &self,
        id: Option<&str>,
        mut input: AutomationInput,
        template: Option<&str>,
        now: i64,
    ) -> AppResult<Option<Automation>> {
        let name = clean_name(&input.name)?;
        let prompt = clean_prompt(&input.prompt)?;
        if let Some(template) = &input.template {
            check_template(template)?;
        }
        let cron = input.cron.trim().to_string();
        schedule::validate(&cron, &input.timezone)?;
        self.change(|list| {
            if let Some(template) = template {
                let registered = self.registered();
                let Some(known) = registered.as_ref() else {
                    return Err(AppError::Internal(
                        "The registered templates can't be read".into(),
                    ));
                };
                let held = list.iter().any(|a| a.template.as_deref() == Some(template));
                if held || known.contains(template) {
                    return Ok(None);
                }
                // One of the user's does its work already.
                if list.iter().any(|a| a.prompt.trim() == prompt) {
                    link(list, template, &prompt);
                    return Ok(None);
                }
            }
            let old = match id {
                Some(id) => Some(list.iter().find(|a| a.id == id).ok_or_else(unknown)?),
                None => None,
            };
            // What a linked one keeps for when it no longer is, which its form doesn't show.
            if let Some(a) = old.filter(|a| root_of(list, &a.id).is_some()) {
                input.set_targets(a.targets());
                input.branch = a.branch;
                input.reuse_thread = a.reuse_thread;
            }
            // Every new branch is a new folder, so there is no thread to go on in.
            input.reuse_thread &= input.branch == AutomationBranch::Current;
            let mut targets = input.targets();
            check_targets(&targets, input.branch)?;
            let links = match (old, template) {
                (Some(a), _) => a.links.clone(),
                (None, Some(_)) => Vec::new(),
                (None, None) => {
                    check_links(list, None, &input.links)?;
                    input.links
                }
            };
            let had = old.map_or_else(Vec::new, Automation::targets);
            for target in &mut targets {
                // The first run may have made the thread while the form was open.
                let kept = had.iter().find(|t| same_folder(t, target));
                let kept = kept.and_then(|t| t.thread_id.clone());
                target.thread_id = target
                    .thread_id
                    .take()
                    .or(kept)
                    .filter(|_| input.reuse_thread);
            }
            let paused = match old {
                Some(a) => a.paused,
                None => template.is_some() || input.paused,
            };
            let mut automation = Automation {
                id: old.map_or_else(new_id, |a| a.id.clone()),
                name,
                prompt: prompt.clone(),
                next_run_at: match paused {
                    true => None,
                    false => schedule::next_after(&cron, &input.timezone, now),
                },
                cron,
                timezone: input.timezone,
                project_id: input.project_id,
                worktree_id: input.worktree_id,
                reuse_thread: input.reuse_thread,
                branch: input.branch,
                thread_id: None,
                more_targets: Vec::new(),
                links,
                model: input.model,
                effort: input.effort,
                permission: input.permission,
                notify: input.notify,
                paused,
                created_at: old.map_or(now, |a| a.created_at),
                updated_at: now,
                runs: old.map_or_else(Vec::new, stamped_runs),
                template: match old {
                    Some(a) => a.template.clone(),
                    None => template.map(str::to_string).or(input.template),
                },
            };
            automation.set_targets(targets);
            match id {
                Some(id) => *find(list, id)? = automation.clone(),
                None => list.push(automation.clone()),
            }
            Ok(Some(automation))
        })
    }

    /// Returns what was deleted, so its running turn can be stopped.
    pub fn delete(&self, id: &str) -> AppResult<Automation> {
        self.change(|list| {
            let at = list.iter().position(|a| a.id == id).ok_or_else(unknown)?;
            Ok(list.remove(at))
        })
    }

    /// `paused` makes it a draft. Ready counts from `now`: what passed as a draft is not missed.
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

    /// Sets the automations that run after this one, in order.
    pub fn set_links(&self, id: &str, links: Vec<String>, now: i64) -> AppResult<Automation> {
        self.change(|list| {
            check_links(list, Some(id), &links)?;
            let a = find(list, id)?;
            a.links = links;
            a.updated_at = now;
            Ok(a.clone())
        })
    }

    /// When the next run is due.
    pub fn next_due(&self) -> Option<i64> {
        self.lock().iter().filter_map(|a| a.next_run_at).min()
    }

    /// Records what is due at `now`, a run for each folder, and moves each schedule on, in one
    /// write, so a crash can't run it twice. However many times passed, there is one run a folder.
    /// Returns each automation's id with its new runs: the `Running` ones are to be started.
    pub fn take_due(&self, now: i64) -> AppResult<Vec<(String, AutomationRun)>> {
        self.change(|list| {
            let going = going_workflows(list);
            let places: Vec<_> = list.iter().map(|a| placed(list, a).targets()).collect();
            let mut taken = Vec::new();
            for (a, targets) in list.iter_mut().zip(places) {
                let Some(due) = a.next_run_at.filter(|due| !a.paused && *due <= now) else {
                    continue;
                };
                let runs: Vec<_> = targets
                    .iter()
                    .map(|target| {
                        let (status, detail) = if now - due > LATE_LIMIT {
                            (RunStatus::Missed, Some(MISSED))
                        } else if is_running_in(a, &target.project_id, &going) {
                            (RunStatus::Skipped, Some(STILL_GOING))
                        } else {
                            (RunStatus::Running, None)
                        };
                        let run = new_run(RunTrigger::Schedule, Some(due), target, now);
                        ended(run, status, detail, now)
                    })
                    .collect();
                taken.extend(runs.iter().map(|run| (a.id.clone(), run.clone())));
                push_runs(a, runs, &going);
                a.next_run_at = schedule::next_after(&a.cron, &a.timezone, now);
            }
            Ok(taken)
        })
    }

    /// Starts the runs the user asked for, one for each folder that is free; the others are
    /// recorded as skipped. Refused when none is. `busy` are the projects whose kept thread is
    /// at work. The schedule does not move. The automation comes back as `placed`.
    pub fn start_manual(
        &self,
        id: &str,
        busy: &[String],
        now: i64,
    ) -> AppResult<(Automation, Vec<AutomationRun>)> {
        self.change(|list| {
            let going = going_workflows(list);
            let at = list.iter().position(|a| a.id == id).ok_or_else(unknown)?;
            let targets = placed(list, &list[at]).targets();
            let a = &mut list[at];
            let runs: Vec<_> = targets
                .iter()
                .map(|target| {
                    let (status, detail) = if is_running_in(a, &target.project_id, &going) {
                        (RunStatus::Skipped, Some(STILL_GOING))
                    } else if busy.contains(&target.project_id) {
                        (RunStatus::Skipped, Some(THREAD_BUSY))
                    } else {
                        (RunStatus::Running, None)
                    };
                    let run = new_run(RunTrigger::Manual, None, target, now);
                    ended(run, status, detail, now)
                })
                .collect();
            if runs.iter().all(|r| r.status != RunStatus::Running) {
                return Err(invalid(match a.runs.iter().any(|r| goes_on(r, &going)) {
                    true => "It is already running",
                    false => "Its thread is busy",
                }));
            }
            push_runs(a, runs.clone(), &going);
            Ok((placed(list, &list[at]), runs))
        })
    }

    /// Notes the thread a run goes on in, which later runs in that folder continue when it
    /// reuses one and still runs there, but not of a linked one, whose own place it is not in.
    /// `false` when the run is gone: its automation was deleted.
    pub fn set_thread(&self, id: &str, run_id: &str, thread_id: &str) -> AppResult<bool> {
        self.change(|list| {
            let is_linked = root_of(list, id).is_some();
            let Some(a) = list.iter_mut().find(|a| a.id == id) else {
                return Ok(false);
            };
            let Some(run) = a.runs.iter_mut().find(|r| r.id == run_id) else {
                return Ok(false);
            };
            run.thread_id = Some(thread_id.to_string());
            if a.reuse_thread && !is_linked {
                let run = run.clone();
                let folder = a.target_of(&run);
                let mut targets = a.targets();
                if let Some(target) = targets.iter_mut().find(|t| same_folder(t, &folder)) {
                    target.thread_id = Some(thread_id.to_string());
                    a.set_targets(targets);
                }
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
            end_run(list, id, run_id, status, detail, now);
            Ok(())
        })
    }

    /// Ends a run that went well and, in the same write, so a crash can't lose or repeat it,
    /// records the run of the step that follows it in the same folder and thread. Returns that
    /// one, to be started, with its automation; `None` when nothing follows.
    pub fn complete_run(
        &self,
        id: &str,
        run_id: &str,
        detail: Option<&str>,
        now: i64,
    ) -> AppResult<Option<(Automation, AutomationRun)>> {
        self.change(|list| {
            let done = end_run(list, id, run_id, RunStatus::Completed, detail, now);
            Ok(done.and_then(|done| record_next_step(list, id, &done, now)))
        })
    }

    /// Takes a removed project out of the automations, deleting those that ran nowhere else. A
    /// linked one takes the place of its workflow instead, while there is one left.
    pub fn forget_project(&self, project_id: &str) -> AppResult<Forgotten> {
        self.change(|list| {
            let mut forgotten = Forgotten::default();
            let is_gone = |t: &AutomationTarget| t.project_id == project_id;
            // One at a time, a workflow's first one before those linked in it: without it they may
            // follow another, which has a place left for them.
            while let Some(at) = list.iter().position(|a| {
                a.targets().iter().all(is_gone) && root_of(list, &a.id).is_none()
            }) {
                forgotten.removed.push(list.remove(at));
            }
            let homes = homes_without(list, is_gone);
            for (a, home) in list.iter_mut().zip(homes) {
                let mut targets = a.targets();
                let before = targets.len();
                targets.retain(|t| !is_gone(t));
                let gone = running_threads(a, |project, _| project == project_id);
                forgotten.stopped.extend(gone);
                if targets.len() < before {
                    a.runs = stamped_runs(a);
                    match home {
                        Some(home) if targets.is_empty() => settle(a, home),
                        _ => a.set_targets(targets),
                    }
                    forgotten.changed.push(a.clone());
                }
            }
            Ok(forgotten)
        })
    }

    /// Takes a removed worktree out of the automations, making drafts of those that ran nowhere
    /// else. A linked one runs where its workflow does, and takes that place if it loses its own.
    pub fn forget_worktree(&self, worktree_id: &str) -> AppResult<Forgotten> {
        let is_gone = |t: &AutomationTarget| t.worktree_id.as_deref() == Some(worktree_id);
        self.change(|list| {
            let mut forgotten = Forgotten::default();
            let homes = homes_without(list, is_gone);
            for (a, home) in list.iter_mut().zip(homes) {
                let gone = running_threads(a, |_, worktree| worktree == Some(worktree_id));
                forgotten.stopped.extend(gone);
                let before = a.clone();
                let mut targets = a.targets();
                targets.retain(|t| !is_gone(t));
                if home.as_ref().map_or(&targets, |home| &home.targets).is_empty() {
                    a.paused = true;
                    a.next_run_at = None;
                }
                if targets.len() < before.targets().len() {
                    a.runs = stamped_runs(a);
                    match home {
                        Some(home) if targets.is_empty() => settle(a, home),
                        _ => a.set_targets(targets),
                    }
                }
                if *a != before {
                    forgotten.changed.push(a.clone());
                }
            }
            Ok(forgotten)
        })
    }
}

/// The first automation of the workflow `id` is linked in: the one that links it, or that one's
/// own, up to one that nothing links. `None` when nothing links it, or they go round in a circle.
fn root_of<'a>(list: &'a [Automation], id: &str) -> Option<&'a Automation> {
    let parent = |id: &str| list.iter().find(|a| a.links.iter().any(|link| link == id));
    let mut root = parent(id)?;
    let mut seen = HashSet::from([id, root.id.as_str()]);
    while let Some(next) = parent(&root.id) {
        if !seen.insert(&next.id) {
            return None;
        }
        root = next;
    }
    Some(root)
}

/// Where a workflow runs, for those linked in it. The threads kept there are its first one's.
struct Home {
    targets: Vec<AutomationTarget>,
    branch: AutomationBranch,
}

/// `None` when it is not linked, so it runs in its own place.
fn home_of(list: &[Automation], id: &str) -> Option<Home> {
    let root = root_of(list, id)?;
    let mut targets = root.targets();
    for target in &mut targets {
        target.thread_id = None;
    }
    let branch = root.branch;
    Some(Home { targets, branch })
}

/// The home of each automation, without the folders that are `gone`.
fn homes_without(
    list: &[Automation],
    gone: impl Fn(&AutomationTarget) -> bool,
) -> Vec<Option<Home>> {
    let homes = list.iter().map(|a| {
        let mut home = home_of(list, &a.id)?;
        home.targets.retain(|t| !gone(t));
        Some(home)
    });
    homes.collect()
}

/// Makes a home the automation's own place.
fn settle(automation: &mut Automation, home: Home) {
    automation.set_targets(home.targets);
    automation.branch = home.branch;
    automation.reuse_thread &= home.branch == AutomationBranch::Current;
}

/// The automation as it runs: a linked one in the folders and on the branch of its workflow, with
/// a new thread each time. The saved one keeps its own, which it has back once nothing links it.
fn placed(list: &[Automation], automation: &Automation) -> Automation {
    let mut placed = automation.clone();
    if let Some(home) = home_of(list, &automation.id) {
        placed.runs = stamped_runs(automation);
        settle(&mut placed, home);
        placed.reuse_thread = false;
    }
    placed
}

/// Takes the automations that are gone out of every workflow.
fn unlink_removed(list: &mut [Automation]) {
    let ids: HashSet<String> = list.iter().map(|a| a.id.clone()).collect();
    for a in list {
        a.links.retain(|id| ids.contains(id));
    }
}

/// Writes how a run ended and returns it, `None` when it is gone.
fn end_run(
    list: &mut [Automation],
    id: &str,
    run_id: &str,
    status: RunStatus,
    detail: Option<&str>,
    now: i64,
) -> Option<AutomationRun> {
    let a = list.iter_mut().find(|a| a.id == id)?;
    let run = a.runs.iter_mut().find(|r| r.id == run_id)?;
    run.status = status;
    run.ended_at = Some(now);
    run.detail = detail.and_then(clip);
    Some(run.clone())
}

/// Records the run of the step after `done`, a run of `id`: the first of the head's links, as
/// they are now, that has not run in that workflow. There is none once the head is gone.
fn record_next_step(
    list: &mut [Automation],
    id: &str,
    done: &AutomationRun,
    now: i64,
) -> Option<(Automation, AutomationRun)> {
    let workflow = done
        .workflow_run_id
        .clone()
        .unwrap_or_else(|| done.id.clone());
    let head = list
        .iter()
        .find(|a| a.runs.iter().any(|r| r.id == workflow))?;
    let ran = |a: &Automation| {
        let mut runs = a.runs.iter();
        runs.any(|r| r.workflow_run_id.as_deref() == Some(workflow.as_str()))
    };
    let mut links = head.links.iter();
    let step = links.find_map(|link| list.iter().position(|a| &a.id == link && !ran(a)))?;
    let (project_id, worktree_id) = list.iter().find(|a| a.id == id)?.folder_of(done);
    let run = AutomationRun {
        id: new_id(),
        status: RunStatus::Running,
        started_at: now,
        ended_at: None,
        project_id: Some(project_id.to_string()),
        worktree_id: worktree_id.map(str::to_string),
        workflow_run_id: Some(workflow.clone()),
        detail: None,
        ..done.clone()
    };
    let mut going = going_workflows(list);
    going.insert(workflow);
    push_runs(&mut list[step], vec![run.clone()], &going);
    Some((list[step].clone(), run))
}

/// Writes `template` on the first automation with that prompt and no template, and returns it.
fn link(list: &mut [Automation], template: &str, prompt: &str) -> Option<Automation> {
    let mut all = list.iter_mut();
    let same = all.find(|a| a.template.is_none() && a.prompt.trim() == prompt.trim())?;
    same.template = Some(template.to_string());
    Some(same.clone())
}

/// `None` when there is a file that can't be read as the list of templates.
fn read_registered(file: &Path) -> AppResult<Option<BTreeSet<String>>> {
    match fs::read_to_string(file) {
        Ok(raw) => Ok(serde_json::from_str(&raw)
            .inspect_err(|e| log::error!("registered templates file is corrupt: {e}"))
            .ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Some(BTreeSet::new())),
        Err(e) => Err(e.into()),
    }
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn write<T: Serialize + ?Sized>(file: &Path, value: &T) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec(value)?)?;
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

/// The workflows with a step running, by the id of the head's run.
fn going_workflows(list: &[Automation]) -> HashSet<String> {
    let runs = list.iter().flat_map(|a| &a.runs);
    let running = runs.filter(|r| r.status == RunStatus::Running);
    running.filter_map(|r| r.workflow_run_id.clone()).collect()
}

/// Whether the run is still going: itself, or the steps that follow it.
fn goes_on(run: &AutomationRun, going: &HashSet<String>) -> bool {
    run.status == RunStatus::Running || going.contains(&run.id)
}

/// A project has one folder of an automation, so one run of it at a time.
fn is_running_in(automation: &Automation, project_id: &str, going: &HashSet<String>) -> bool {
    automation
        .runs
        .iter()
        .any(|r| goes_on(r, going) && automation.folder_of(r).0 == project_id)
}

/// The threads of the runs going in the folders `inside` picks.
fn running_threads(
    automation: &Automation,
    inside: impl Fn(&str, Option<&str>) -> bool,
) -> Vec<String> {
    let going = automation.runs.iter().filter(|r| {
        let (project_id, worktree_id) = automation.folder_of(r);
        r.status == RunStatus::Running && inside(project_id, worktree_id)
    });
    going.filter_map(|r| r.thread_id.clone()).collect()
}

/// The runs with their folder written on each, before the first folder, which the old ones
/// go by, changes.
fn stamped_runs(automation: &Automation) -> Vec<AutomationRun> {
    let mut runs = automation.runs.clone();
    for run in runs.iter_mut().filter(|r| r.project_id.is_none()) {
        run.project_id = Some(automation.project_id.clone());
        run.worktree_id = automation.worktree_id.clone();
    }
    runs
}

fn same_folder(a: &AutomationTarget, b: &AutomationTarget) -> bool {
    a.project_id == b.project_id && a.worktree_id == b.worktree_id
}

fn check_targets(targets: &[AutomationTarget], branch: AutomationBranch) -> AppResult<()> {
    let mut seen = HashSet::new();
    if !targets.iter().all(|t| seen.insert(&t.project_id)) {
        return Err(invalid("Pick one folder per project"));
    }
    if branch == AutomationBranch::New && targets.iter().any(|t| t.worktree_id.is_some()) {
        return Err(invalid("A new branch needs a project, not a worktree"));
    }
    Ok(())
}

/// What may run after `id`, which a new one doesn't have yet.
fn check_links(list: &[Automation], id: Option<&str>, links: &[String]) -> AppResult<()> {
    if links.len() > MAX_LINKS {
        return Err(invalid("Link up to 10 automations"));
    }
    let mut seen = HashSet::new();
    for link in links {
        if Some(link.as_str()) == id {
            return Err(invalid("An automation can't follow itself"));
        }
        if !seen.insert(link) {
            return Err(invalid("Pick each automation once"));
        }
        if !list.iter().any(|a| &a.id == link) {
            return Err(unknown());
        }
    }
    Ok(())
}

fn new_run(
    trigger: RunTrigger,
    scheduled_at: Option<i64>,
    target: &AutomationTarget,
    now: i64,
) -> AutomationRun {
    AutomationRun {
        id: new_id(),
        trigger,
        status: RunStatus::Running,
        scheduled_at,
        started_at: now,
        ended_at: None,
        thread_id: None,
        project_id: Some(target.project_id.clone()),
        worktree_id: target.worktree_id.clone(),
        workflow_run_id: None,
        detail: None,
    }
}

/// A new run that already is as it will be, unless it is one to start.
fn ended(run: AutomationRun, status: RunStatus, detail: Option<&str>, now: i64) -> AutomationRun {
    AutomationRun {
        status,
        ended_at: (status != RunStatus::Running).then_some(now),
        detail: detail.map(str::to_string),
        ..run
    }
}

/// Adds the newest runs, in the order of their folders, and drops the oldest ones past the
/// limit, but never a running one, nor one of a workflow that is `going`: it says what ran.
fn push_runs(automation: &mut Automation, runs: Vec<AutomationRun>, going: &HashSet<String>) {
    automation.runs.splice(0..0, runs);
    let mut seen = 0;
    automation.runs.retain(|r| {
        seen += 1;
        let step = r.workflow_run_id.as_ref();
        seen <= MAX_RUNS || goes_on(r, going) || step.is_some_and(|id| going.contains(id))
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

/// Which templates there are is the webview's to know: here one only has to look like an id.
fn check_template(template: &str) -> AppResult<()> {
    match is_id(template) {
        true => Ok(()),
        false => Err(invalid("Unknown template")),
    }
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_TEMPLATE_LEN && id.bytes().all(|b| b.is_ascii_alphabetic())
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::services::provider::Permission;

    fn fields() -> Value {
        json!({
            "name": "Nightly",
            "prompt": "Run the tests",
            "cron": "0 9 * * *",
            "timezone": "UTC",
            "projectId": "p",
            "worktreeId": null,
            "reuseThread": false,
            "threadId": null,
            "model": "sonnet",
            "effort": "high",
            "permission": "edit",
            "notify": "all",
            "paused": false,
        })
    }

    fn with(mut base: Value, more: Value) -> Value {
        base.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        base
    }

    fn input(more: Value) -> AutomationInput {
        serde_json::from_value(with(fields(), more)).unwrap()
    }

    #[test]
    fn one_saved_before_branches_or_as_main_runs_on_the_current_one() {
        assert_eq!(input(json!({})).branch, AutomationBranch::Current);
        assert_eq!(
            input(json!({ "branch": "main" })).branch,
            AutomationBranch::Current
        );
        assert_eq!(
            input(json!({ "branch": "new" })).branch,
            AutomationBranch::New
        );
    }

    fn register(store: &AutomationStore, template: &str, more: Value) -> Option<Automation> {
        let own = with(json!({ "prompt": template }), more);
        store.register_template(template, input(own), 0).unwrap()
    }

    #[test]
    fn a_new_one_is_a_draft_unless_it_says_ready() {
        let (dir, store) = temp();
        let mut silent = fields();
        silent.as_object_mut().unwrap().remove("paused");
        let silent: AutomationInput = serde_json::from_value(silent).unwrap();
        let draft = store.save(None, silent, 0).unwrap();
        assert!(draft.paused);
        assert_eq!(draft.next_run_at, None);
        assert!(store.take_due(i64::MAX).unwrap().is_empty());

        let ready = store.save(None, input(json!({})), 0).unwrap();
        assert!(!ready.paused);
        assert!(ready.next_run_at.is_some());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saving_keeps_the_status_and_counts_the_next_run_anew_when_ready() {
        let (dir, store) = temp();
        let draft = store
            .save(None, input(json!({ "paused": true })), 0)
            .unwrap();
        let saved = store.save(Some(&draft.id), input(json!({})), 1).unwrap();
        assert!(saved.paused);
        assert_eq!(saved.next_run_at, None);

        let ready = store.set_paused(&draft.id, false, 2).unwrap();
        let hourly = input(json!({ "paused": true, "cron": "0 * * * *" }));
        let saved = store.save(Some(&draft.id), hourly, 2).unwrap();
        assert!(!saved.paused);
        assert!(saved.next_run_at.is_some());
        assert_ne!(saved.next_run_at, ready.next_run_at);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_template_is_registered_once_and_always_as_a_draft() {
        let (dir, store) = temp();
        let report = register(&store, "standup", json!({})).unwrap();
        assert_eq!(report.template.as_deref(), Some("standup"));
        assert!(report.paused);
        assert_eq!(report.next_run_at, None);

        let full = register(&store, "fixTests", json!({ "permission": "full" })).unwrap();
        assert!(full.paused);
        assert_eq!(full.permission, Permission::Full);

        assert_eq!(register(&store, "standup", json!({})), None);
        assert_eq!(register(&store, "fixTests", json!({})), None);
        assert_eq!(store.list().len(), 2);
        assert_eq!(store.registered_templates(), ["fixTests", "standup"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_template_stays_registered_after_its_automation_is_deleted_and_a_restart() {
        let (dir, store) = temp();
        let file = dir.join("automations.json");
        let deleted = register(&store, "standup", json!({})).unwrap();
        store.delete(&deleted.id).unwrap();
        register(&store, "changelog", json!({})).unwrap();
        store.forget_project("p").unwrap();

        let store = AutomationStore::load(file, 1).unwrap();
        assert!(store.list().is_empty());
        assert_eq!(store.registered_templates(), ["changelog", "standup"]);
        assert_eq!(register(&store, "standup", json!({})), None);
        assert_eq!(register(&store, "changelog", json!({})), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_quit_before_the_templates_were_written_is_made_up_by_the_automation() {
        let (dir, store) = temp();
        let file = dir.join("automations.json");
        let saved = register(&store, "standup", json!({})).unwrap();
        fs::remove_file(dir.join("automation-templates.json")).unwrap();

        let store = AutomationStore::load(file.clone(), 1).unwrap();
        assert_eq!(register(&store, "standup", json!({})), None);
        store.delete(&saved.id).unwrap();

        let store = AutomationStore::load(file, 2).unwrap();
        assert_eq!(register(&store, "standup", json!({})), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_refused_registration_can_be_tried_again() {
        let (dir, store) = temp();
        let refused = input(json!({ "prompt": " " }));
        assert!(store.register_template("standup", refused, 0).is_err());
        assert!(store.registered_templates().is_empty());
        assert!(register(&store, "standup", json!({})).is_some());
        let odd = input(json!({}));
        assert!(store.register_template("not an id", odd, 0).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn editing_a_registered_one_keeps_its_template() {
        let (dir, store) = temp();
        let saved = register(&store, "standup", json!({})).unwrap();
        let edited = store
            .save(Some(&saved.id), input(json!({ "name": "Mine" })), 1)
            .unwrap();
        assert_eq!(edited.template.as_deref(), Some("standup"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_made_by_hand_from_a_template_registers_it_and_starts_as_any() {
        let (dir, store) = temp();
        let made = input(json!({ "template": "standup", "permission": "full" }));
        let saved = store.save(None, made, 0).unwrap();
        assert_eq!(saved.template.as_deref(), Some("standup"));
        assert!(!saved.paused);
        assert_eq!(store.registered_templates(), ["standup"]);

        store.delete(&saved.id).unwrap();
        assert_eq!(register(&store, "standup", json!({})), None);
        let odd = input(json!({ "template": "not an id" }));
        assert!(store.save(None, odd, 0).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_from_an_earlier_build_with_a_templates_prompt_is_linked_as_it_is() {
        let (dir, store) = temp();
        let old = input(json!({ "prompt": "Write the notes" }));
        let old = store.save(None, old, 0).unwrap();
        let old = store.set_paused(&old.id, true, 1).unwrap();
        assert_eq!(store.link_template("standup", "Another").unwrap(), None);

        let linked = store.link_template("standup", " Write the notes\n").unwrap();
        let expected = Automation {
            template: Some("standup".into()),
            ..old.clone()
        };
        assert_eq!(linked, Some(expected.clone()));
        assert_eq!(store.list(), [expected]);
        store.delete(&old.id).unwrap();
        assert_eq!(register(&store, "standup", json!({})), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn registering_never_makes_a_second_one_of_a_prompt() {
        let (dir, store) = temp();
        let own = input(json!({ "prompt": "standup" }));
        let own = store.save(None, own, 0).unwrap();
        assert_eq!(register(&store, "standup", json!({})), None);
        assert_eq!(store.list().len(), 1);
        assert_eq!(store.get(&own.id).unwrap().template.as_deref(), Some("standup"));
        assert_eq!(store.registered_templates(), ["standup"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn calls_at_the_same_time_register_it_once() {
        let (dir, store) = temp();
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| register(&store, "standup", json!({})));
            }
        });
        assert_eq!(store.list().len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_registered_while_the_list_of_templates_cannot_be_read() {
        let (dir, _) = temp();
        fs::create_dir_all(&dir).unwrap();
        let kept = dir.join("automation-templates.json");
        fs::write(&kept, "not json").unwrap();

        let store = AutomationStore::load(dir.join("automations.json"), 0).unwrap();
        assert!(store
            .register_template("standup", input(json!({})), 0)
            .is_err());
        store.save(None, input(json!({})), 0).unwrap();
        assert_eq!(fs::read_to_string(&kept).unwrap(), "not json");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_branch_per_run_keeps_no_thread_and_takes_only_projects() {
        let (dir, store) = temp();
        let reused = input(json!({ "branch": "new", "reuseThread": true, "threadId": "t" }));
        let saved = store.save(None, reused, 0).unwrap();
        assert!(!saved.reuse_thread);
        assert_eq!(saved.thread_id, None);

        let in_worktree = input(json!({ "branch": "new", "worktreeId": "w" }));
        assert!(matches!(
            store.save(None, in_worktree, 0),
            Err(AppError::InvalidInput(_))
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_saved_with_an_icon_or_a_category_is_still_read() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-automations-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("automations.json");
        let own = json!({
            "id": "a", "paused": false, "createdAt": 1, "updatedAt": 1, "nextRunAt": null, "runs": [],
        });
        let old = json!({ "id": "b", "category": "reports", "icon": "bolt" });
        let saved = with(fields(), own);
        fs::write(&file, json!([saved.clone(), with(saved, old)]).to_string()).unwrap();

        let store = AutomationStore::load(file, 2).unwrap();
        for id in ["a", "b"] {
            assert!(!store.get(id).unwrap().paused);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    /// An automation of the projects "p" and "q", "q" in its worktree "w".
    fn two() -> AutomationInput {
        input(json!({
            "moreTargets": [{ "projectId": "q", "worktreeId": "w", "threadId": null }],
        }))
    }

    fn temp() -> (PathBuf, AutomationStore) {
        let dir = std::env::temp_dir().join(format!("tiny-coder-automations-{}", new_id()));
        let store = AutomationStore::load(dir.join("automations.json"), 0).unwrap();
        (dir, store)
    }

    fn projects(a: &Automation) -> Vec<String> {
        a.targets().into_iter().map(|t| t.project_id).collect()
    }

    /// Each run's project and status, newest firing first and in the order of the folders.
    fn runs(a: &Automation) -> Vec<(&str, RunStatus)> {
        let of = |r: &AutomationRun| (a.folder_of(r).0 == "p", r.status);
        a.runs
            .iter()
            .map(of)
            .map(|(p, status)| (if p { "p" } else { "q" }, status))
            .collect()
    }

    fn finish(store: &AutomationStore, id: &str, project: &str) {
        let a = store.get(id).unwrap();
        for run in a.runs.iter().filter(|r| a.folder_of(r).0 == project) {
            if run.status == RunStatus::Running {
                store
                    .finish_run(id, &run.id, RunStatus::Completed, None, 1)
                    .unwrap();
            }
        }
    }

    #[test]
    fn a_file_with_one_folder_is_read_as_it_is_and_one_folder_is_written_that_way() {
        let (dir, _) = temp();
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("automations.json");
        let run = json!({
            "id": "r", "trigger": "manual", "status": "failed", "scheduledAt": null,
            "startedAt": 1, "endedAt": 2, "threadId": "t", "detail": null,
        });
        let own = json!({
            "id": "a", "paused": false, "createdAt": 1, "updatedAt": 1, "nextRunAt": null,
            "runs": [run],
        });
        fs::write(&file, json!([with(fields(), own)]).to_string()).unwrap();

        let store = AutomationStore::load(file.clone(), 2).unwrap();
        let read = store.get("a").unwrap();
        assert_eq!(projects(&read), ["p"]);
        assert_eq!(read.folder_of(&read.runs[0]), ("p", None));

        store.set_paused("a", true, 3).unwrap();
        let raw: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(raw[0].get("moreTargets").is_none());
        assert!(raw[0]["runs"][0].get("projectId").is_none());

        // Its old run stays with the folder that was the first, whatever comes after.
        store.save(Some("a"), two(), 4).unwrap();
        assert_eq!(
            store.get("a").unwrap().runs[0].project_id.as_deref(),
            Some("p")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn several_folders_are_saved_and_read_back() {
        let (dir, store) = temp();
        let id = store.save(None, two(), 1).unwrap().id;
        let file = dir.join("automations.json");
        let read = AutomationStore::load(file.clone(), 2)
            .unwrap()
            .get(&id)
            .unwrap();
        assert_eq!(projects(&read), ["p", "q"]);
        assert_eq!(read.targets()[1].worktree_id.as_deref(), Some("w"));
        let raw: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(raw[0]["projectId"], "p");

        let twice =
            json!({ "moreTargets": [{ "projectId": "p", "worktreeId": "w", "threadId": null }] });
        assert!(store.save(None, input(twice), 3).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_folder_has_its_own_run_and_a_busy_one_is_skipped() {
        use RunStatus::{Missed, Running, Skipped};
        let (dir, store) = temp();
        let id = store.save(None, two(), 0).unwrap().id;

        let due = store.next_due().unwrap();
        assert_eq!(store.take_due(due).unwrap().len(), 2);
        let a = store.get(&id).unwrap();
        assert_eq!(runs(&a), [("p", Running), ("q", Running)]);

        finish(&store, &id, "q");
        store.take_due(store.next_due().unwrap()).unwrap();
        let a = store.get(&id).unwrap();
        assert_eq!(runs(&a)[..2], [("p", Skipped), ("q", Running)]);

        let late = store.next_due().unwrap() + LATE_LIMIT + 1;
        store.take_due(late).unwrap();
        let a = store.get(&id).unwrap();
        assert_eq!(runs(&a)[..2], [("p", Missed), ("q", Missed)]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn running_by_hand_starts_what_can_and_is_refused_when_nothing_can() {
        use RunStatus::{Running, Skipped};
        let (dir, store) = temp();
        let id = store.save(None, two(), 0).unwrap().id;
        let started = |busy: &[&str]| {
            let busy: Vec<String> = busy.iter().map(|p| p.to_string()).collect();
            store.start_manual(&id, &busy, 1)
        };

        assert_eq!(started(&[]).unwrap().1.len(), 2);
        assert!(started(&[]).is_err());
        assert_eq!(store.get(&id).unwrap().runs.len(), 2);

        finish(&store, &id, "p");
        let (a, _) = started(&[]).unwrap();
        assert_eq!(runs(&a)[..2], [("p", Running), ("q", Skipped)]);

        finish(&store, &id, "p");
        finish(&store, &id, "q");
        let (a, _) = started(&["p"]).unwrap();
        assert_eq!(runs(&a)[..2], [("p", Skipped), ("q", Running)]);
        assert_eq!(a.runs[0].detail.as_deref(), Some(THREAD_BUSY));

        finish(&store, &id, "q");
        let refused = started(&["p", "q"]).unwrap_err();
        assert_eq!(refused.public_message(), "Its thread is busy");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_folder_goes_on_in_its_own_thread() {
        let (dir, store) = temp();
        let reuse = || AutomationInput {
            reuse_thread: true,
            ..two()
        };
        let id = store.save(None, reuse(), 0).unwrap().id;
        let (_, started) = store.start_manual(&id, &[], 1).unwrap();
        for (run, thread) in started.iter().zip(["tp", "tq"]) {
            assert!(store.set_thread(&id, &run.id, thread).unwrap());
        }
        // A form opened before the runs has no thread to send back.
        let a = store.save(Some(&id), reuse(), 2).unwrap();
        let threads: Vec<_> = a
            .targets()
            .into_iter()
            .filter_map(|t| t.thread_id)
            .collect();
        assert_eq!(threads, ["tp", "tq"]);
        assert_eq!(a.target_of(&a.runs[1]).thread_id.as_deref(), Some("tq"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_removed_project_takes_its_folder_and_the_last_one_takes_the_automation() {
        let (dir, store) = temp();
        let id = store.save(None, two(), 0).unwrap().id;
        let (_, started) = store.start_manual(&id, &[], 1).unwrap();
        for (run, thread) in started.iter().zip(["tp", "tq"]) {
            store.set_thread(&id, &run.id, thread).unwrap();
        }

        let first = store.forget_project("p").unwrap();
        assert!(first.removed.is_empty());
        assert_eq!(projects(&first.changed[0]), ["q"]);
        assert_eq!(first.stopped, ["tp"]);

        let last = store.forget_project("q").unwrap();
        assert_eq!(last.removed.len(), 1);
        assert!(store.list().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_removed_worktree_takes_its_folder_and_only_the_last_one_makes_a_draft() {
        let (dir, store) = temp();
        let id = store.save(None, two(), 0).unwrap().id;
        let (_, started) = store.start_manual(&id, &[], 1).unwrap();
        for (run, thread) in started.iter().zip(["tp", "tq"]) {
            store.set_thread(&id, &run.id, thread).unwrap();
        }
        let only = store
            .save(
                None,
                input(json!({ "projectId": "q", "worktreeId": "w" })),
                0,
            )
            .unwrap()
            .id;

        let forgotten = store.forget_worktree("w").unwrap();
        assert!(forgotten.removed.is_empty());
        assert_eq!(forgotten.changed.len(), 2);
        assert_eq!(forgotten.stopped, ["tq"]);
        let a = store.get(&id).unwrap();
        assert_eq!(projects(&a), ["p"]);
        assert!(!a.paused);
        let alone = store.get(&only).unwrap();
        assert!(alone.paused);
        assert_eq!(alone.worktree_id.as_deref(), Some("w"));
        fs::remove_dir_all(dir).unwrap();
    }

    /// A draft of its own, to be linked after another.
    fn step(store: &AutomationStore, name: &str) -> String {
        let fields = input(json!({ "name": name, "projectId": "own", "paused": true }));
        store.save(None, fields, 0).unwrap().id
    }

    fn link_to(store: &AutomationStore, head: &str, steps: &[&String]) {
        let links = steps.iter().map(|id| id.to_string()).collect();
        store.set_links(head, links, 0).unwrap();
    }

    /// Runs one of a single folder by hand and returns its run's id.
    fn start(store: &AutomationStore, id: &str) -> String {
        store.start_manual(id, &[], 1).unwrap().1[0].id.clone()
    }

    /// Completes a run and returns the id of the step that follows, with that one's run.
    fn complete(store: &AutomationStore, id: &str, run: &str) -> Option<(String, AutomationRun)> {
        let next = store.complete_run(id, run, None, 2).unwrap();
        next.map(|(a, run)| (a.id, run))
    }

    #[test]
    fn a_workflow_runs_its_steps_in_order_in_the_heads_thread_and_folder() {
        let (dir, store) = temp();
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let reusing = input(json!({ "projectId": "own", "reuseThread": true, "paused": true }));
        let first = store.save(None, reusing, 0).unwrap().id;
        let own = start(&store, &first);
        store.set_thread(&first, &own, "own").unwrap();
        complete(&store, &first, &own);
        let second = step(&store, "Second");
        let nested = step(&store, "Nested");
        link_to(&store, &first, &[&nested]);
        link_to(&store, &head, &[&first, &second]);

        let fired = start(&store, &head);
        store.set_thread(&head, &fired, "t").unwrap();
        let (id, run) = complete(&store, &head, &fired).unwrap();
        assert_eq!(id, first);
        assert_eq!(run.status, RunStatus::Running);
        assert_eq!(run.trigger, RunTrigger::Manual);
        assert_eq!(run.thread_id.as_deref(), Some("t"));
        assert_eq!(run.project_id.as_deref(), Some("p"));
        assert_eq!(run.workflow_run_id.as_ref(), Some(&fired));

        let (id, run) = complete(&store, &first, &run.id).unwrap();
        assert_eq!(id, second);
        assert_eq!(run.workflow_run_id.as_ref(), Some(&fired));
        assert_eq!(complete(&store, &second, &run.id), None);
        assert!(store.get(&nested).unwrap().runs.is_empty());
        let kept = store.get(&first).unwrap().targets()[0].thread_id.clone();
        assert_eq!(kept.as_deref(), Some("own"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn edits_during_a_workflow_count_from_the_next_step_and_none_runs_twice() {
        let (dir, store) = temp();
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let [a, b, c, d] = ["A", "B", "C", "D"].map(|name| step(&store, name));
        link_to(&store, &head, &[&a, &b, &c]);
        let (id, run) = complete(&store, &head, &start(&store, &head)).unwrap();
        assert_eq!(id, a);

        link_to(&store, &head, &[&c, &a, &d]);
        let (id, run) = complete(&store, &a, &run.id).unwrap();
        assert_eq!(id, c);
        let (id, run) = complete(&store, &c, &run.id).unwrap();
        assert_eq!(id, d);
        assert_eq!(complete(&store, &d, &run.id), None);
        assert!(store.get(&b).unwrap().runs.is_empty());
        assert_eq!(store.get(&a).unwrap().runs.len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_head_counts_as_running_while_a_step_of_it_does() {
        let (dir, store) = temp();
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let after = step(&store, "After");
        link_to(&store, &head, &[&after]);
        let (_, run) = complete(&store, &head, &start(&store, &head)).unwrap();

        let refused = store.start_manual(&head, &[], 3).unwrap_err();
        assert_eq!(refused.public_message(), "It is already running");
        let due = store.take_due(store.next_due().unwrap()).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].1.status, RunStatus::Skipped);
        assert_eq!(due[0].1.detail.as_deref(), Some(STILL_GOING));

        assert_eq!(complete(&store, &after, &run.id), None);
        assert!(store.start_manual(&head, &[], 4).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_folder_of_a_head_has_a_workflow_of_its_own() {
        let (dir, store) = temp();
        let head = store.save(None, two(), 0).unwrap().id;
        let [a, b] = ["A", "B"].map(|name| step(&store, name));
        link_to(&store, &head, &[&a, &b]);
        let (_, fired) = store.start_manual(&head, &[], 1).unwrap();
        let (_, in_p) = complete(&store, &head, &fired[0].id).unwrap();
        let (_, in_q) = complete(&store, &head, &fired[1].id).unwrap();
        assert_eq!(in_p.project_id.as_deref(), Some("p"));
        assert_eq!(in_q.project_id.as_deref(), Some("q"));
        assert_eq!(in_q.worktree_id.as_deref(), Some("w"));

        let (id, next) = complete(&store, &a, &in_q.id).unwrap();
        assert_eq!(id, b);
        assert_eq!(next.project_id.as_deref(), Some("q"));
        assert_eq!(next.workflow_run_id.as_ref(), Some(&fired[1].id));
        let (id, next) = complete(&store, &a, &in_p.id).unwrap();
        assert_eq!(id, b);
        assert_eq!(next.workflow_run_id.as_ref(), Some(&fired[0].id));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn links_are_checked_kept_by_saving_and_lose_what_is_removed() {
        let (dir, store) = temp();
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let [a, b] = ["A", "B"].map(|name| step(&store, name));
        let many: Vec<String> = (0..11).map(|i| step(&store, &format!("{i}"))).collect();
        let refused = |links: &[&str]| {
            let links = links.iter().map(|id| id.to_string()).collect();
            store.set_links(&head, links, 1).is_err()
        };
        assert!(refused(&[&head]));
        assert!(refused(&["unknown"]));
        assert!(refused(&[&a, &a]));
        assert!(refused(
            &many.iter().map(String::as_str).collect::<Vec<_>>()
        ));
        assert!(store.get(&head).unwrap().links.is_empty());
        let gone = step(&store, "Gone");
        link_to(&store, &head, &[&a, &gone, &b]);

        let saved = store.save(Some(&head), input(json!({})), 2).unwrap();
        assert_eq!(saved.links, [a.clone(), gone.clone(), b.clone()]);
        store.delete(&gone).unwrap();
        store.delete(&a).unwrap();
        assert_eq!(store.get(&head).unwrap().links, std::slice::from_ref(&b));

        let (_, run) = complete(&store, &head, &start(&store, &head)).unwrap();
        store.delete(&head).unwrap();
        assert_eq!(complete(&store, &b, &run.id), None);
        assert_eq!(store.get(&b).unwrap().runs[0].status, RunStatus::Completed);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_restart_stops_the_step_going_and_what_has_no_workflow_is_written_without_one() {
        let (dir, store) = temp();
        let file = dir.join("automations.json");
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let after = step(&store, "After");
        start(&store, &head);
        let raw = fs::read_to_string(&file).unwrap();
        assert!(!raw.contains("\"links\"") && !raw.contains("\"workflowRunId\""));

        let store = AutomationStore::load(file.clone(), 2).unwrap();
        assert!(store.get(&head).unwrap().links.is_empty());
        let raw = fs::read_to_string(&file).unwrap();
        assert!(!raw.contains("\"links\"") && !raw.contains("\"workflowRunId\""));

        link_to(&store, &head, &[&after]);
        complete(&store, &head, &start(&store, &head));
        let store = AutomationStore::load(file, 3).unwrap();
        let cut = store.get(&after).unwrap();
        assert_eq!(cut.runs[0].status, RunStatus::Stopped);
        assert!(cut.runs[0].workflow_run_id.is_some());
        assert!(store.start_manual(&head, &[], 4).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_one_is_saved_with_its_links_which_a_later_save_leaves_alone() {
        let (dir, store) = temp();
        let a = step(&store, "A");
        let b = step(&store, "B");
        let links = |links: &[&str]| input(json!({ "links": links }));
        let many: Vec<String> = (0..11).map(|n| step(&store, &format!("{n}"))).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        let count = store.list().len();
        for refused in [&[a.as_str(), a.as_str()][..], &["gone"][..], &many[..]] {
            assert!(store.save(None, links(refused), 1).is_err());
        }
        assert_eq!(store.list().len(), count);

        let head = store.save(None, links(&[&b, &a]), 1).unwrap();
        assert_eq!(head.links, [b.clone(), a.clone()]);
        assert!(store.is_linked(&a));
        let saved = store.save(Some(&head.id), links(&[]), 2).unwrap();
        assert_eq!(saved.links, head.links);
        let saved = store.save(Some(&head.id), links(&["gone"]), 3).unwrap();
        assert_eq!(saved.links, head.links);

        let made = register(&store, "standup", json!({ "links": [a] })).unwrap();
        assert!(made.links.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    /// A ready one of the project "own", which runs in it until it is linked.
    fn ready(store: &AutomationStore) -> String {
        let fields = input(json!({ "projectId": "own" }));
        store.save(None, fields, 0).unwrap().id
    }

    #[test]
    fn a_linked_one_runs_where_its_workflow_does_until_it_is_unlinked() {
        let (dir, store) = temp();
        let after = ready(&store);
        let middle = step(&store, "Middle");
        let head = store
            .save(None, AutomationInput { paused: true, ..two() }, 0)
            .unwrap()
            .id;
        link_to(&store, &head, &[&middle]);
        // Of a workflow in a workflow: the first one's place is everyone's.
        link_to(&store, &middle, &[&after]);

        let due = store.take_due(store.next_due().unwrap()).unwrap();
        let folders: Vec<_> = due
            .iter()
            .map(|(id, run)| {
                assert_eq!(id, &after);
                (run.project_id.as_deref(), run.worktree_id.as_deref())
            })
            .collect();
        assert_eq!(folders, [(Some("p"), None), (Some("q"), Some("w"))]);
        for (id, run) in &due {
            store
                .finish_run(id, &run.id, RunStatus::Completed, None, 1)
                .unwrap();
        }
        let (by_hand, started) = store.start_manual(&after, &[], 2).unwrap();
        assert_eq!(started.len(), 2);
        assert_eq!(projects(&by_hand), ["p", "q"]);
        assert_eq!(projects(&store.get(&after).unwrap()), ["own"]);
        for run in &started {
            store
                .finish_run(&after, &run.id, RunStatus::Completed, None, 3)
                .unwrap();
        }

        link_to(&store, &middle, &[]);
        let (_, started) = store.start_manual(&after, &[], 4).unwrap();
        assert_eq!(started.len(), 1);
        assert_eq!(started[0].project_id.as_deref(), Some("own"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn those_linked_in_a_circle_run_in_their_own_place() {
        let (dir, store) = temp();
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        let after = step(&store, "After");
        let last = step(&store, "Last");
        link_to(&store, &head, &[&after, &last]);
        link_to(&store, &after, &[&head]);
        for id in [&head, &after, &last] {
            assert!(!store.is_linked(id));
            assert_eq!(store.placed(id).unwrap(), store.get(id).unwrap());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_linked_one_keeps_its_own_place_when_saved_and_its_own_thread_when_run() {
        let (dir, store) = temp();
        let own = json!({ "projectId": "own", "reuseThread": true });
        let after = store.save(None, input(own), 0).unwrap().id;
        let run = start(&store, &after);
        store.set_thread(&after, &run, "own thread").unwrap();
        complete(&store, &after, &run);
        // Its workflow is in the same folder, on new branches.
        let head = input(json!({ "projectId": "own", "branch": "new" }));
        let head = store.save(None, head, 0).unwrap().id;
        link_to(&store, &head, &[&after]);

        let placed = store.placed(&after).unwrap();
        assert_eq!(placed.branch, AutomationBranch::New);
        assert!(!placed.reuse_thread);
        assert_eq!(placed.thread_id, None);
        let run = start(&store, &after);
        store.set_thread(&after, &run, "another").unwrap();

        let elsewhere = json!({ "name": "Renamed", "branch": "new" });
        let saved = store.save(Some(&after), input(elsewhere), 2).unwrap();
        assert_eq!(saved.name, "Renamed");
        assert_eq!(projects(&saved), ["own"]);
        assert_eq!(saved.branch, AutomationBranch::Current);
        assert!(saved.reuse_thread);
        assert_eq!(saved.thread_id.as_deref(), Some("own thread"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_linked_one_that_loses_its_project_takes_its_workflows_place() {
        let (dir, store) = temp();
        let after = ready(&store);
        let head = store.save(None, two(), 0).unwrap().id;
        link_to(&store, &head, &[&after]);

        let forgotten = store.forget_project("own").unwrap();
        assert!(forgotten.removed.is_empty());
        let kept = store.get(&after).unwrap();
        assert_eq!(forgotten.changed, std::slice::from_ref(&kept));
        assert_eq!(projects(&kept), ["p", "q"]);
        assert!(!kept.paused);

        store.forget_project("p").unwrap();
        assert_eq!(projects(&store.get(&after).unwrap()), ["q"]);
        assert_eq!(store.forget_project("q").unwrap().removed.len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_removed_project_leaves_those_that_still_follow_one_with_a_place() {
        let (dir, store) = temp();
        // Before those it follows, as the order they were made in must not matter.
        let last = store.save(None, input(json!({})), 0).unwrap().id;
        let middle = ready(&store);
        let head = store.save(None, input(json!({})), 0).unwrap().id;
        link_to(&store, &head, &[&middle]);
        link_to(&store, &middle, &[&last]);

        let removed = store.forget_project("p").unwrap().removed;
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].id, head);
        assert_eq!(projects(&store.get(&middle).unwrap()), ["own"]);
        assert_eq!(projects(&store.get(&last).unwrap()), ["own"]);
        assert_eq!(store.get(&middle).unwrap().links, [last]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_linked_one_is_a_draft_once_its_workflow_has_no_worktree_left() {
        let (dir, store) = temp();
        let own = json!({ "projectId": "own", "worktreeId": "mine" });
        let after = store.save(None, input(own), 0).unwrap().id;
        let head = input(json!({ "projectId": "q", "worktreeId": "w" }));
        let head = store.save(None, head, 0).unwrap().id;
        link_to(&store, &head, &[&after]);

        assert_eq!(store.forget_worktree("mine").unwrap().changed.len(), 1);
        let kept = store.get(&after).unwrap();
        assert!(!kept.paused);
        assert_eq!(kept.worktree_id.as_deref(), Some("w"));

        store.save(Some(&head), input(json!({ "projectId": "q", "worktreeId": "v" })), 1).unwrap();
        assert_eq!(store.forget_worktree("v").unwrap().changed.len(), 2);
        for id in [&head, &after] {
            assert!(store.get(id).unwrap().paused);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
