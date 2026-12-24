//! What happens in the projects that have a bot, kept as `activity.json` in the app data dir,
//! with what was last seen of their folders and pull requests. Plain Rust, no Tauri types.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::hash::Hash;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::error::AppResult;
use crate::models::{ActivityEvent, ActivityKind, ChecksState, MergeState, PullRequest};
use crate::services::workspace::now_millis;

/// Events kept of each project.
const KEPT_EVENTS: usize = 200;
/// Pull requests remembered of each project, those with the highest numbers.
const KEPT_PULLS: usize = 100;

/// One look at a folder, to compare with the one before.
pub struct Look {
    pub project_id: String,
    pub folder_id: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    /// A merge or rebase is left halfway.
    pub halfway: bool,
    /// What git alone says.
    pub conflicts: bool,
    /// Those of the branch; `None` when they were not read.
    pub pulls: Option<Vec<PullRequest>>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    project_id: String,
    branch: Option<String>,
    conflicts: bool,
    /// The commit the forge said has conflicts.
    forge: Option<String>,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pull {
    state: String,
    checks: Option<ChecksState>,
    /// The commit `checks` are of.
    head_sha: Option<String>,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct Watch {
    #[serde(default, deserialize_with = "entries")]
    folders: HashMap<String, Folder>,
    #[serde(default, deserialize_with = "entries")]
    pulls: HashMap<String, BTreeMap<u64, Pull>>,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Data {
    #[serde(default)]
    last_id: u64,
    #[serde(default, deserialize_with = "readable")]
    events: Vec<ActivityEvent>,
    #[serde(default)]
    watch: Watch,
}

/// Passes over what this build can't read, such as an event of a newer kind.
fn readable<'de, D: Deserializer<'de>, T: DeserializeOwned>(from: D) -> Result<Vec<T>, D::Error> {
    let all = Vec::<Value>::deserialize(from)?.into_iter();
    Ok(all.filter_map(|v| serde_json::from_value(v).ok()).collect())
}

fn entries<'de, D, K, V>(from: D) -> Result<HashMap<K, V>, D::Error>
where
    D: Deserializer<'de>,
    K: Deserialize<'de> + Eq + Hash,
    V: DeserializeOwned,
{
    let all = HashMap::<K, Value>::deserialize(from)?.into_iter();
    Ok(all
        .filter_map(|(k, v)| Some((k, serde_json::from_value(v).ok()?)))
        .collect())
}

/// Its lock is a leaf: nothing else is locked while it is held.
pub struct ActivityLog {
    file: PathBuf,
    data: Mutex<Data>,
}

impl ActivityLog {
    /// Loads the log from `file`, starting empty when it does not exist yet.
    pub fn load(file: PathBuf) -> AppResult<Self> {
        let data = match fs::read_to_string(&file) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
                log::error!("activity file is corrupt, starting over: {e}");
                Data::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Data::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            file,
            data: Mutex::new(data),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Data> {
        // Only replaced whole, so a poisoned lock still holds a good one.
        self.data.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn change<T>(&self, edit: impl FnOnce(&mut Data) -> T) -> AppResult<T> {
        let mut data = self.lock();
        let mut next = data.clone();
        let out = edit(&mut next);
        if next != *data {
            write(&self.file, &next)?;
            *data = next;
        }
        Ok(out)
    }

    /// Keeps the events, giving each its id and time, and returns them.
    pub fn record(&self, mut new: Vec<ActivityEvent>) -> AppResult<Vec<ActivityEvent>> {
        self.change(|data| {
            let now = now_millis();
            for event in &mut new {
                data.last_id += 1;
                event.id = data.last_id;
                event.at = now;
                data.events.push(event.clone());
            }
            let mut count: HashMap<String, usize> = HashMap::new();
            // Newest first, to drop the oldest of a project that has too many.
            data.events.reverse();
            data.events.retain(|e| {
                let n = count.entry(e.project_id.clone()).or_default();
                *n += 1;
                *n <= KEPT_EVENTS
            });
            data.events.reverse();
            new
        })
    }

    /// The project's events after that id, oldest first.
    pub fn since(&self, project_id: &str, after_id: u64) -> Vec<ActivityEvent> {
        let data = self.lock();
        let events = data.events.iter();
        events
            .filter(|e| e.project_id == project_id && e.id > after_id)
            .cloned()
            .collect()
    }

    /// Keeps new ids above `id`: a log that started over would repeat those a bot was told,
    /// and it would hear of none of them.
    pub fn start_after(&self, id: u64) {
        let mut data = self.lock();
        data.last_id = data.last_id.max(id);
    }

    pub fn last_id(&self) -> u64 {
        self.lock().last_id
    }

    pub fn forget_project(&self, project_id: &str) -> AppResult<()> {
        self.change(|data| {
            data.events.retain(|e| e.project_id != project_id);
            data.watch.folders.retain(|_, f| f.project_id != project_id);
            data.watch.pulls.remove(project_id);
        })
    }

    /// Forgets what was seen of the folders and projects that are not watched any more.
    pub fn keep(&self, folders: &HashSet<String>, projects: &HashSet<String>) -> AppResult<()> {
        self.change(|data| {
            data.watch.folders.retain(|id, _| folders.contains(id));
            data.watch.pulls.retain(|id, _| projects.contains(id));
        })
    }

    /// Saves what a look saw and returns what is new in it, to be published.
    pub fn observe(&self, look: Look) -> AppResult<Vec<ActivityEvent>> {
        self.change(|data| compare(&mut data.watch, look))
    }
}

/// What is new in a look at a folder. A folder never seen says nothing.
fn compare(watch: &mut Watch, look: Look) -> Vec<ActivityEvent> {
    let former = watch.folders.get(&look.folder_id);
    let seen = former.is_some();
    // A rebase halfway is on no branch: it is still the one it was on.
    let branch = look.branch.or_else(|| {
        let former = former.filter(|_| look.halfway);
        former.and_then(|f| f.branch.clone())
    });
    let same = former.filter(|f| f.branch == branch);
    let head = look.head.as_deref();
    let said = same
        .and_then(|f| f.forge.clone())
        .filter(|sha| Some(sha.as_str()) == head);
    let at_head = |p: &&PullRequest| head.is_some() && p.head_sha.as_deref() == head;
    let pulls = look.pulls.unwrap_or_default();
    let pull = pulls
        .iter()
        .filter(at_head)
        .max_by_key(|p| p.state == "open");
    let (forge, kept) = match pull {
        Some(p) if p.state == "open" => match p.merge.as_ref().map(|m| m.state) {
            Some(MergeState::Conflicts) => (look.head.clone(), false),
            None | Some(MergeState::Checking) => (said, same.is_some_and(|f| f.conflicts)),
            Some(_) => (None, false),
        },
        Some(_) => (None, false),
        None => (said, false),
    };
    let conflicts = look.conflicts || forge.is_some() || kept;

    let event = |kind, title: &str| {
        let mut event = ActivityEvent::new(&look.project_id, kind, title);
        event.folder_id = Some(look.folder_id.clone());
        event
    };
    let mut new = Vec::new();
    let was = same.is_some_and(|f| f.conflicts);
    if seen && conflicts != was {
        let kind = match conflicts {
            true => ActivityKind::Conflicts,
            false => ActivityKind::ConflictsSolved,
        };
        new.push(event(kind, branch.as_deref().unwrap_or("Detached HEAD")));
    }
    let folder = Folder {
        project_id: look.project_id.clone(),
        branch,
        conflicts,
        forge,
    };

    let known = watch.pulls.entry(look.project_id.clone()).or_default();
    for p in &pulls {
        let waits = |state: &str| matches!(state, "open" | "draft");
        // Too old to be remembered: it would be new on every look.
        let lowest = known.keys().next();
        if known.len() >= KEPT_PULLS && lowest.is_some_and(|lowest| p.number < *lowest) {
            continue;
        }
        let old = known.get(&p.number);
        let mut next = old.cloned().unwrap_or_default();
        next.state.clone_from(&p.state);
        let mut told = Vec::new();
        match (old.map(|o| waits(&o.state)), waits(&p.state)) {
            (None | Some(false), true) => told.push((
                ActivityKind::PullRequestOpen,
                match p.state.as_str() {
                    "draft" => "is a draft",
                    _ => "is open",
                },
            )),
            (Some(true), false) if p.state == "merged" => {
                told.push((ActivityKind::PullRequestMerged, "was merged"))
            }
            (Some(true), false) => told.push((ActivityKind::PullRequestClosed, "was closed")),
            _ => {}
        }
        if let Some(checks) = p.checks {
            let before = old.and_then(|o| o.checks);
            let same_head = old.is_some_and(|o| o.head_sha == p.head_sha);
            match checks {
                ChecksState::Failed if before != Some(checks) || !same_head => {
                    told.push((ActivityKind::ChecksFailed, "has failed checks"))
                }
                ChecksState::Passed if before.is_some_and(|b| b != checks) => {
                    told.push((ActivityKind::ChecksPassed, "passed its checks"))
                }
                _ => {}
            }
            next.checks = Some(checks);
            next.head_sha.clone_from(&p.head_sha);
        }
        if seen {
            new.extend(told.into_iter().map(|(kind, what)| {
                let mut event = event(kind, &p.title);
                event.detail = Some(format!("#{} {what}", p.number));
                event.url = Some(p.url.clone());
                event
            }));
        }
        known.insert(p.number, next);
    }
    while known.len() > KEPT_PULLS {
        known.pop_first();
    }
    watch.folders.insert(look.folder_id, folder);
    new
}

/// Writes next to the file first, so a quit halfway never leaves half of it.
fn write(file: &Path, data: &Data) -> AppResult<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec(data)?)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Mergeability;
    use crate::services::workspace::new_id;

    fn pull(head: &str, checks: Option<ChecksState>, merge: Option<MergeState>) -> PullRequest {
        PullRequest {
            number: 7,
            title: "Add bots".into(),
            url: "https://example.invalid/pull/7".into(),
            state: "open".into(),
            checks,
            merge: merge.map(|state| Mergeability {
                state,
                methods: Vec::new(),
                base: "main".into(),
                head_sha: head.into(),
                reason: None,
            }),
            messages: None,
            head_sha: Some(head.into()),
            newer: false,
        }
    }

    fn told(watch: &mut Watch, head: &str, pulls: Vec<PullRequest>) -> Vec<ActivityKind> {
        let look = Look {
            project_id: "p".into(),
            folder_id: "p".into(),
            branch: Some("feat".into()),
            head: Some(head.into()),
            halfway: false,
            conflicts: false,
            pulls: Some(pulls),
        };
        compare(watch, look).into_iter().map(|e| e.kind).collect()
    }

    #[test]
    fn a_pull_request_that_shows_up_after_a_silent_first_look_is_told_once() {
        let mut watch = Watch::default();
        let open = || vec![pull("a", None, None)];

        assert_eq!(told(&mut watch, "a", vec![]), []);
        assert_eq!(
            told(&mut watch, "a", open()),
            [ActivityKind::PullRequestOpen]
        );
        assert_eq!(told(&mut watch, "a", open()), []);
        assert_eq!(told(&mut watch, "a", vec![]), []);

        let failing = vec![pull(
            "a",
            Some(ChecksState::Failed),
            Some(MergeState::Conflicts),
        )];
        assert_eq!(told(&mut Watch::default(), "a", failing), []);
    }

    #[test]
    fn failed_checks_are_told_once_for_each_commit() {
        let mut watch = Watch::default();
        let failed = |head| vec![pull(head, Some(ChecksState::Failed), None)];
        told(&mut watch, "a", vec![pull("a", None, None)]);

        assert_eq!(
            told(&mut watch, "a", failed("a")),
            [ActivityKind::ChecksFailed]
        );
        assert_eq!(told(&mut watch, "a", failed("a")), []);
        assert_eq!(
            told(&mut watch, "b", failed("b")),
            [ActivityKind::ChecksFailed]
        );
    }

    #[test]
    fn conflicts_are_told_as_they_appear_and_are_solved_not_while_checking() {
        let mut watch = Watch::default();
        let says = |head, state| vec![pull(head, None, Some(state))];
        told(&mut watch, "a", says("a", MergeState::Ready));

        let appeared = told(&mut watch, "a", says("a", MergeState::Conflicts));
        let pushed = told(&mut watch, "b", says("b", MergeState::Checking));
        let solved = told(&mut watch, "b", says("b", MergeState::Ready));

        assert_eq!(appeared, [ActivityKind::Conflicts]);
        assert_eq!(pushed, []);
        assert_eq!(solved, [ActivityKind::ConflictsSolved]);
    }

    #[test]
    fn an_event_of_an_unknown_kind_does_not_lose_the_others() {
        let dir = std::env::temp_dir().join(format!("tiny-coder-activity-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        let event = |id, kind| serde_json::json!({"id": id, "at": 1, "projectId": "p", "kind": kind, "title": "t"});
        let raw = serde_json::json!({
            "lastId": 3,
            "events": [event(1, "turnFailed"), event(2, "teleported"), event(3, "conflicts")],
        });
        fs::write(dir.join("activity.json"), raw.to_string()).unwrap();

        let log = ActivityLog::load(dir.join("activity.json")).unwrap();

        let kept: Vec<u64> = log.since("p", 0).iter().map(|e| e.id).collect();
        assert_eq!(kept, [1, 3]);
        fs::remove_dir_all(dir).unwrap();
    }
}
