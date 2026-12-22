//! The checks of a pull request: GitHub Actions runs plus third-party checks, rolled up for
//! the list and laid out in columns for the pipeline dialog. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::{ChecksState, JobStatus, Pipeline, PipelineGroup, PipelineJob, PipelineStep};
use crate::services::git;
use crate::services::link_info::github_get;

const SUMMARY_MAX: usize = 2000;

/// The checks of a commit rolled up; `None` when there are none or they can't be read.
pub fn checks_state(owner: &str, repo: &str, sha: &str) -> Option<ChecksState> {
    let commit = read_commit(&format!("/repos/{owner}/{repo}"), sha).ok()?;
    commit.state()
}

/// What GitHub knows about the checks of a commit.
struct CommitChecks {
    runs: Value,
    checks: Value,
    statuses: Value,
}

fn read_commit(base: &str, sha: &str) -> AppResult<CommitChecks> {
    Ok(CommitChecks {
        runs: read(&format!("{base}/actions/runs?head_sha={sha}&per_page=100"))?,
        checks: read(&format!("{base}/commits/{sha}/check-runs?per_page=100"))?,
        statuses: read(&format!("{base}/commits/{sha}/status?per_page=100"))?,
    })
}

impl CommitChecks {
    /// The runs the pipeline shows, their jobs and every other check, rolled up. The jobs of a
    /// superseded run don't count; a run counts by itself because it can fail without any job.
    fn state(&self) -> Option<ChecksState> {
        let runs = newest_runs(items(&self.runs, "workflow_runs"));
        let shown = |id: u64| runs.iter().any(|r| r["id"].as_u64() == Some(id));
        let checks = items(&self.checks, "check_runs").filter(|c| job_run(c).map_or(true, &shown));
        roll_up(
            runs.iter()
                .copied()
                .chain(checks)
                .map(run_status)
                .chain(items(&self.statuses, "statuses").map(commit_status)),
        )
    }

    /// The checks that are not a job of an Actions run.
    fn others(&self) -> Vec<PipelineJob> {
        items(&self.checks, "check_runs")
            .filter(|c| job_run(c).is_none())
            .filter_map(check_job)
            .chain(items(&self.statuses, "statuses").filter_map(status_job))
            .collect()
    }
}

/// The Actions run a check run is a job of, from its page (`.../actions/runs/1/job/2`).
fn job_run(check: &Value) -> Option<u64> {
    let (_, rest) = check["details_url"]
        .as_str()?
        .split_once("/actions/runs/")?;
    let (id, tail) = rest.split_once('/')?;
    if !tail.starts_with("job/") {
        return None;
    }
    id.parse().ok()
}

fn roll_up(statuses: impl Iterator<Item = JobStatus>) -> Option<ChecksState> {
    let mut state = None;
    for status in statuses {
        match status {
            JobStatus::Failed => return Some(ChecksState::Failed),
            JobStatus::Queued | JobStatus::Running => state = Some(ChecksState::Running),
            JobStatus::Passed => state = state.or(Some(ChecksState::Passed)),
            JobStatus::Cancelled | JobStatus::Skipped | JobStatus::Manual => {}
        }
    }
    state
}

/// The status of an Actions run, job or step, or of a check run.
fn run_status(v: &Value) -> JobStatus {
    match v["status"].as_str() {
        Some("completed") => match v["conclusion"].as_str() {
            Some("success") => JobStatus::Passed,
            Some("failure" | "timed_out" | "startup_failure") => JobStatus::Failed,
            Some("neutral" | "skipped") => JobStatus::Skipped,
            Some("action_required") => JobStatus::Manual,
            _ => JobStatus::Cancelled,
        },
        Some("in_progress") => JobStatus::Running,
        // A deployment waiting for its approval.
        Some("waiting") => JobStatus::Manual,
        _ => JobStatus::Queued,
    }
}

/// The status of a legacy commit status (Vercel, CircleCI).
fn commit_status(v: &Value) -> JobStatus {
    match v["state"].as_str() {
        Some("success") => JobStatus::Passed,
        Some("failure" | "error") => JobStatus::Failed,
        _ => JobStatus::Running,
    }
}

fn items<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v[key].as_array().into_iter().flatten()
}

fn string(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn read(path: &str) -> AppResult<Value> {
    github_get(path).map_err(|_| AppError::Network("Can't read the pipeline".into()))
}

/// The pipeline of pull request `number`. The order of the jobs comes from the workflow
/// files of the local checkout.
pub fn fetch(root: &Path, owner: &str, repo: &str, number: u64) -> AppResult<Pipeline> {
    let base = format!("/repos/{owner}/{repo}");
    let pull = read(&format!("{base}/pulls/{number}"))?;
    let (Some(sha), Some(url)) = (string(&pull["head"]["sha"]), string(&pull["html_url"])) else {
        return Err(AppError::Network("Can't read the pipeline".into()));
    };

    let commit = read_commit(&base, &sha)?;
    let runs = newest_runs(items(&commit.runs, "workflow_runs"));
    let mut groups = Vec::with_capacity(runs.len() + 1);
    for run in &runs {
        let Some(id) = run["id"].as_u64() else {
            continue;
        };
        let completed = run["status"].as_str() == Some("completed");
        let jobs = read(&format!(
            "{base}/actions/runs/{id}/jobs?filter=latest&per_page=100"
        ))?;
        let mut jobs: Vec<PipelineJob> = items(&jobs, "jobs")
            .filter_map(|j| action_job(j, completed))
            .collect();
        if jobs.is_empty() && run_status(run) == JobStatus::Failed {
            jobs.push(unstarted_job(run, id));
        }
        let workflow = run["path"]
            .as_str()
            .and_then(|p| p.split('@').next())
            .and_then(|p| git::workflow_at(root, &sha, p));
        let mut name = string(&run["name"]).unwrap_or_else(|| "Workflow".into());
        let events = runs
            .iter()
            .filter(|r| r["workflow_id"] == run["workflow_id"])
            .count();
        if events > 1 {
            let event = run["event"].as_str().unwrap_or_default();
            name = format!("{name} ({event})");
        }
        groups.push(PipelineGroup {
            id: format!("run:{id}"),
            name,
            url: string(&run["html_url"]),
            run_id: Some(id),
            can_rerun: completed,
            stages: stages(workflow.as_deref(), jobs),
        });
    }

    let others = commit.others();
    if !others.is_empty() {
        groups.push(PipelineGroup {
            id: "checks".into(),
            name: "Other checks".into(),
            url: None,
            run_id: None,
            can_rerun: false,
            stages: vec![others],
        });
    }

    Ok(Pipeline {
        url: format!("{url}/checks"),
        groups,
    })
}

/// Only the newest run of each workflow and event, in the order the workflows first appear.
fn newest_runs<'a>(runs: impl Iterator<Item = &'a Value>) -> Vec<&'a Value> {
    let mut kept: Vec<&Value> = Vec::new();
    for run in runs {
        let same = kept
            .iter_mut()
            .find(|k| k["workflow_id"] == run["workflow_id"] && k["event"] == run["event"]);
        match same {
            Some(k) if run["id"].as_u64() > k["id"].as_u64() => *k = run,
            Some(_) => {}
            None => kept.push(run),
        }
    }
    kept
}

fn action_job(v: &Value, run_completed: bool) -> Option<PipelineJob> {
    let id = v["id"].as_u64()?;
    Some(PipelineJob {
        id: id.to_string(),
        name: string(&v["name"])?,
        status: run_status(v),
        url: string(&v["html_url"]),
        started_at: string(&v["started_at"]),
        completed_at: string(&v["completed_at"]),
        steps: items(v, "steps")
            .filter_map(|s| {
                Some(PipelineStep {
                    name: string(&s["name"])?,
                    status: run_status(s),
                })
            })
            .collect(),
        summary: None,
        rerun_id: run_completed.then_some(id),
    })
}

/// Stands for a run that failed before any job, as with an invalid workflow file.
fn unstarted_job(run: &Value, id: u64) -> PipelineJob {
    PipelineJob {
        id: format!("run:{id}"),
        name: "Couldn't start".into(),
        status: JobStatus::Failed,
        url: string(&run["html_url"]),
        started_at: None,
        completed_at: None,
        steps: Vec::new(),
        summary: Some("The workflow failed before running any job.".into()),
        rerun_id: None,
    }
}

fn check_job(v: &Value) -> Option<PipelineJob> {
    let summary = [&v["output"]["title"], &v["output"]["summary"]]
        .into_iter()
        .filter_map(string)
        .collect::<Vec<_>>()
        // Markdown: a line of its own for the title takes a blank one.
        .join("\n\n");
    Some(PipelineJob {
        id: format!("check:{}", v["id"].as_u64()?),
        name: string(&v["name"])?,
        status: run_status(v),
        url: string(&v["details_url"]).or_else(|| string(&v["html_url"])),
        started_at: string(&v["started_at"]),
        completed_at: string(&v["completed_at"]),
        steps: Vec::new(),
        summary: clip(summary),
        rerun_id: None,
    })
}

fn status_job(v: &Value) -> Option<PipelineJob> {
    let name = string(&v["context"])?;
    Some(PipelineJob {
        id: format!("status:{name}"),
        name,
        status: commit_status(v),
        url: string(&v["target_url"]),
        started_at: None,
        completed_at: None,
        steps: Vec::new(),
        summary: string(&v["description"]).and_then(clip),
        rerun_id: None,
    })
}

fn clip(s: String) -> Option<String> {
    (!s.is_empty()).then(|| s.chars().take(SUMMARY_MAX).collect())
}

/// A job as the workflow file declares it.
struct Declared {
    id: String,
    name: String,
    needs: Vec<String>,
}

fn declared_jobs(workflow: &str) -> Option<Vec<Declared>> {
    let yaml: serde_yaml_ng::Value = serde_yaml_ng::from_str(workflow).ok()?;
    yaml.get("jobs")?
        .as_mapping()?
        .iter()
        .map(|(id, job)| {
            let id = id.as_str()?.to_string();
            let name = job.get("name").and_then(|n| n.as_str()).unwrap_or(&id);
            let needs = match job.get("needs") {
                None => Vec::new(),
                Some(n) => match n.as_str() {
                    Some(one) => vec![one.to_string()],
                    None => n
                        .as_sequence()?
                        .iter()
                        .map(|v| v.as_str().map(String::from))
                        .collect::<Option<_>>()?,
                },
            };
            Some(Declared {
                name: name.to_string(),
                id,
                needs,
            })
        })
        .collect()
}

/// The length of the longest `needs` path to a job. `None` for a cycle or an unknown job.
fn depth<'a>(
    id: &'a str,
    jobs: &'a [Declared],
    known: &mut HashMap<&'a str, Option<usize>>,
) -> Option<usize> {
    if let Some(hit) = known.get(id) {
        return *hit;
    }
    // Stays `None` while its needs are walked, which is how a cycle shows.
    known.insert(id, None);
    let job = jobs.iter().find(|j| j.id == id)?;
    let mut column = 0;
    for need in &job.needs {
        column = column.max(depth(need, jobs, known)? + 1);
    }
    known.insert(id, Some(column));
    Some(column)
}

/// The declared job an API job comes from: by its name, or as one of its matrix or
/// reusable workflow jobs, or by the text around the expressions in its name. `None` when
/// two jobs fit equally well.
fn declared_for<'a>(name: &str, jobs: &'a [Declared]) -> Option<&'a Declared> {
    if let Some(exact) = jobs.iter().find(|j| j.name == name) {
        return Some(exact);
    }
    let fits = |j: &Declared| match (j.name.split_once("${{"), j.name.rsplit_once("}}")) {
        (Some((before, _)), Some((_, after))) => name
            .strip_prefix(before)
            .filter(|rest| rest.contains(after))
            .map(|_| before.len() + after.len()),
        _ => name
            .strip_prefix(j.name.as_str())
            .filter(|rest| rest.starts_with(" (") || rest.starts_with(" / "))
            .map(|_| j.name.len()),
    };
    let best = jobs.iter().filter_map(fits).max()?;
    let mut matches = jobs.iter().filter(|j| fits(j) == Some(best));
    let only = matches.next()?;
    matches.next().is_none().then_some(only)
}

fn columns(workflow: &str, jobs: &[PipelineJob]) -> Option<Vec<Vec<PipelineJob>>> {
    let declared = declared_jobs(workflow)?;
    let mut known = HashMap::new();
    let mut stages: Vec<Vec<PipelineJob>> = Vec::new();
    for job in jobs {
        let source = declared_for(&job.name, &declared)?;
        let column = depth(&source.id, &declared, &mut known)?;
        if stages.len() <= column {
            stages.resize_with(column + 1, Vec::new);
        }
        stages[column].push(job.clone());
    }
    stages.retain(|s| !s.is_empty());
    Some(stages)
}

/// The jobs in the columns their `needs` give. One column when the order isn't known.
fn stages(workflow: Option<&str>, jobs: Vec<PipelineJob>) -> Vec<Vec<PipelineJob>> {
    match workflow.and_then(|w| columns(w, &jobs)) {
        Some(stages) => stages,
        None if jobs.is_empty() => Vec::new(),
        None => vec![jobs],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn job(name: &str) -> PipelineJob {
        PipelineJob {
            id: name.into(),
            name: name.into(),
            status: JobStatus::Passed,
            url: None,
            started_at: None,
            completed_at: None,
            steps: Vec::new(),
            summary: None,
            rerun_id: None,
        }
    }

    fn names(stages: &[Vec<PipelineJob>]) -> Vec<Vec<&str>> {
        stages
            .iter()
            .map(|s| s.iter().map(|j| j.name.as_str()).collect())
            .collect()
    }

    #[test]
    fn rolls_checks_up_to_the_worst() {
        use JobStatus::*;
        let state = |s: &[JobStatus]| roll_up(s.iter().copied());
        assert_eq!(state(&[Passed, Running, Failed]), Some(ChecksState::Failed));
        assert_eq!(state(&[Passed, Queued]), Some(ChecksState::Running));
        assert_eq!(state(&[Cancelled, Passed]), Some(ChecksState::Passed));
        assert_eq!(state(&[Cancelled, Skipped]), None);
    }

    #[test]
    fn a_superseded_run_does_not_count_but_a_run_without_jobs_does() {
        let run = |id: u64, conclusion: &str| {
            json!({ "id": id, "workflow_id": 1, "event": "pull_request",
                    "status": "completed", "conclusion": conclusion })
        };
        let job_of = |run: u64, conclusion: &str| {
            json!({ "id": run * 10, "name": "test", "status": "completed", "conclusion": conclusion,
                    "details_url": format!("https://github.com/o/r/actions/runs/{run}/job/9") })
        };
        let commit = |runs: Value, checks: Value| CommitChecks {
            runs: json!({ "workflow_runs": runs }),
            checks: json!({ "check_runs": checks }),
            statuses: json!({ "statuses": [] }),
        };

        let rerun = commit(
            json!([run(2, "success"), run(1, "failure")]),
            json!([job_of(2, "success"), job_of(1, "failure")]),
        );
        assert_eq!(rerun.state(), Some(ChecksState::Passed));
        assert!(rerun.others().is_empty());

        let invalid = commit(json!([run(1, "startup_failure")]), json!([]));
        assert_eq!(invalid.state(), Some(ChecksState::Failed));
    }

    #[test]
    fn places_jobs_after_what_they_need() {
        let workflow = "
jobs:
  lint: {}
  test:
    name: Test ${{ matrix.node }}
    needs: lint
  build:
    needs: [lint]
  deploy:
    needs: [test, build]
";
        let jobs = ["deploy", "Test 20", "Test 22", "build", "lint"].map(job);
        let stages = stages(Some(workflow), jobs.to_vec());
        assert_eq!(
            names(&stages),
            [
                vec!["lint"],
                vec!["Test 20", "Test 22", "build"],
                vec!["deploy"]
            ]
        );
    }

    #[test]
    fn keeps_one_column_when_the_order_is_unknown() {
        let jobs = vec![job("a"), job("b")];
        for workflow in [
            None,
            Some("jobs: ["),
            Some("jobs:\n  a: {}\n"),
            Some("jobs:\n  a: { needs: b }\n  b: { needs: a }\n"),
            // Either job could be the one named `b`.
            Some("jobs:\n  a: {}\n  x: { name: '${{ m.x }}', needs: a }\n  y: { name: '${{ m.y }}' }\n"),
        ] {
            assert_eq!(names(&stages(workflow, jobs.clone())), [vec!["a", "b"]]);
        }
    }
}
