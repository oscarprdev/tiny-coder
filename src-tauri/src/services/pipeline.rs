//! The checks of a pull request: GitHub Actions runs plus third-party checks, rolled up for
//! the list, listed for each commit of it and laid out in columns for one of them. Plain Rust, no
//! Tauri types.

use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::{
    ChecksState, JobStatus, PipelineGroup, PipelineJob, PipelineRun, PipelineStep,
};
use crate::services::github_api::graphql;
use crate::services::link_info::github_get;
use crate::services::{git, github};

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

/// GitHub's word for a state, in lowercase: GraphQL writes them in capitals, REST doesn't.
fn word(v: &Value) -> Option<String> {
    v.as_str().map(str::to_ascii_lowercase)
}

fn is_word(v: &Value, expected: &str) -> bool {
    word(v).as_deref() == Some(expected)
}

/// The status of an Actions run, job or step, or of a check run.
fn run_status(v: &Value) -> JobStatus {
    match word(&v["status"]).as_deref() {
        Some("completed") => match word(&v["conclusion"]).as_deref() {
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
    match word(&v["state"]).as_deref() {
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

/// The checks of commit `sha`: a group for each workflow run, and one for all the others. The
/// order of the jobs comes from the workflow files of the local checkout.
pub fn fetch(root: &Path, owner: &str, repo: &str, sha: &str) -> AppResult<Vec<PipelineGroup>> {
    if !git::is_sha(sha) {
        return Err(AppError::InvalidInput("Invalid commit".into()));
    }
    let base = format!("/repos/{owner}/{repo}");
    let commit = read_commit(&base, sha)?;
    let runs = newest_runs(items(&commit.runs, "workflow_runs"));
    let mut groups = Vec::with_capacity(runs.len() + 1);
    for run in &runs {
        let Some(id) = run["id"].as_u64() else {
            continue;
        };
        let jobs = read(&format!(
            "{base}/actions/runs/{id}/jobs?filter=latest&per_page=100"
        ))?;
        let workflow = workflow_path(run).and_then(|p| git::workflow_at(root, sha, p));
        groups.extend(run_group(run, &runs, &jobs, workflow.as_deref()));
    }
    groups.extend(other_group(commit.others()));
    Ok(groups)
}

/// Where the file of a run's workflow is in the repository.
fn workflow_path(run: &Value) -> Option<&str> {
    run["path"].as_str()?.split('@').next()
}

/// One of the `runs` of a commit, with its `jobs`.
fn run_group(
    run: &Value,
    runs: &[&Value],
    jobs: &Value,
    workflow: Option<&str>,
) -> Option<PipelineGroup> {
    let id = run["id"].as_u64()?;
    let status = run_status(run);
    let completed = is_word(&run["status"], "completed");
    let mut jobs: Vec<PipelineJob> = items(jobs, "jobs")
        .filter_map(|j| action_job(j, completed))
        .collect();
    if jobs.is_empty() {
        jobs.push(unstarted_job(run, id, status));
    }
    let mut name = string(&run["name"]).unwrap_or_else(|| "Workflow".into());
    let events = runs
        .iter()
        .filter(|r| r["workflow_id"] == run["workflow_id"])
        .count();
    if events > 1 {
        let event = run["event"].as_str().unwrap_or_default();
        name = format!("{name} ({event})");
    }
    Some(PipelineGroup {
        id: format!("run:{id}"),
        name,
        number: run["run_number"].as_u64(),
        url: string(&run["html_url"]),
        run_id: Some(id),
        can_rerun: completed,
        stages: stages(workflow, jobs),
    })
}

fn other_group(jobs: Vec<PipelineJob>) -> Option<PipelineGroup> {
    (!jobs.is_empty()).then(|| PipelineGroup {
        id: "checks".into(),
        name: "Other checks".into(),
        number: None,
        url: None,
        run_id: None,
        can_rerun: false,
        stages: vec![jobs],
    })
}

/// The checks of every commit in one request. A force push takes commits off the pull request, so
/// the last one before each comes from its timeline. The aliases are the names of the REST API.
const RUNS: &str = "
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      headRefOid
      commits(last: 100) { nodes { commit { ...Checks } } }
      timelineItems(itemTypes: HEAD_REF_FORCE_PUSHED_EVENT, last: 20) {
        nodes { ... on HeadRefForcePushedEvent { beforeCommit { ...Checks } } }
      }
    }
  }
}
fragment Checks on Commit {
  oid
  messageHeadline
  url
  author { name avatarUrl(size: 48) user { login } }
  checkSuites(first: 20) {
    nodes {
      status
      conclusion
      createdAt
      creator { login avatarUrl(size: 48) }
      workflowRun {
        id: databaseId
        run_number: runNumber
        event
        html_url: url
        file { path }
        workflow { databaseId name }
      }
      checkRuns(first: 50, filterBy: { checkType: LATEST }) {
        nodes {
          id: databaseId
          name
          status
          conclusion
          started_at: startedAt
          completed_at: completedAt
          html_url: url
          details_url: detailsUrl
        }
      }
    }
  }
  status {
    contexts {
      context
      state
      createdAt
      target_url: targetUrl
      creator { login avatarUrl(size: 48) }
    }
  }
}";

/// What ran for each commit of pull request `number`, newest first. Reading every commit takes
/// GraphQL, so only the last one is known while signed out.
pub fn runs(root: &Path, owner: &str, repo: &str, number: u64) -> AppResult<Vec<PipelineRun>> {
    if github::read_token().is_none() {
        return Ok(last_run(root, owner, repo, number)?.into_iter().collect());
    }
    let variables = json!({ "owner": owner, "repo": repo, "number": number });
    let data = graphql(RUNS, variables)?;
    let pull = &data["repository"]["pullRequest"];
    if pull.is_null() {
        return Err(AppError::NotFound("Can't find that pull request".into()));
    }
    Ok(parse_runs(root, pull))
}

fn last_run(root: &Path, owner: &str, repo: &str, number: u64) -> AppResult<Option<PipelineRun>> {
    let base = format!("/repos/{owner}/{repo}");
    let pull = read(&format!("{base}/pulls/{number}"))?;
    let sha = string(&pull["head"]["sha"])
        .ok_or_else(|| AppError::Network("Can't read the pipeline".into()))?;
    let groups = fetch(root, owner, repo, &sha)?;
    if groups.is_empty() {
        return Ok(None);
    }
    let commit = read(&format!("{base}/commits/{sha}"))?;
    let message = commit["commit"]["message"].as_str().unwrap_or_default();
    let author = string(&commit["author"]["login"])
        .or_else(|| string(&commit["commit"]["author"]["name"]))
        .unwrap_or_else(|| "ghost".into());
    let avatar = string(&commit["author"]["avatar_url"]);
    let jobs = groups.iter().flat_map(|g| g.stages.iter().flatten());
    Ok(Some(PipelineRun {
        title: message.lines().next().unwrap_or_default().trim().into(),
        url: checks_page(&commit["html_url"]),
        by: author.clone(),
        by_avatar: avatar.clone(),
        author,
        avatar,
        created_at: jobs.filter_map(|j| j.started_at.clone()).min(),
        latest: true,
        sha,
        groups,
    }))
}

fn checks_page(commit_url: &Value) -> String {
    format!("{}/checks", commit_url.as_str().unwrap_or_default())
}

fn nodes(connection: &Value) -> impl Iterator<Item = &Value> {
    items(connection, "nodes")
}

fn parse_runs(root: &Path, pull: &Value) -> Vec<PipelineRun> {
    let replaced = nodes(&pull["timelineItems"]).map(|n| &n["beforeCommit"]);
    let listed = nodes(&pull["commits"]).map(|n| &n["commit"]);
    let mut commits: Vec<&Value> = Vec::new();
    for commit in replaced.chain(listed) {
        if commit["oid"].is_string() && !commits.iter().any(|c| c["oid"] == commit["oid"]) {
            commits.push(commit);
        }
    }

    // The workflow files of the newest commit that is here stand for those of them all: reading
    // each commit's own would take a `git` call per run. The pipeline itself reads its own.
    let here = commits
        .iter()
        .rev()
        .filter_map(|c| c["oid"].as_str())
        .find(|sha| git::has_commit(root, sha));
    let mut files: HashMap<String, Option<String>> = HashMap::new();
    let mut workflow = |path: &str| {
        files
            .entry(path.to_string())
            .or_insert_with(|| git::workflow_at(root, here?, path))
            .clone()
    };

    let mut runs: Vec<PipelineRun> = commits
        .into_iter()
        .filter_map(|commit| commit_run(commit, &pull["headRefOid"], &mut workflow))
        .collect();
    runs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    runs
}

/// What ran for a commit, `None` when nothing did.
fn commit_run(
    commit: &Value,
    head: &Value,
    workflow: &mut impl FnMut(&str) -> Option<String>,
) -> Option<PipelineRun> {
    // GitHub opens an empty suite for every app that could check a commit.
    let suites: Vec<&Value> = nodes(&commit["checkSuites"])
        .filter(|s| !s["workflowRun"].is_null() || nodes(&s["checkRuns"]).next().is_some())
        .collect();
    let contexts = || items(&commit["status"], "contexts");

    let actions: Vec<Value> = suites.iter().filter_map(|s| suite_run(s)).collect();
    let newest = newest_runs(actions.iter());
    let mut groups: Vec<PipelineGroup> = newest
        .iter()
        .filter_map(|run| {
            let file = workflow_path(run).and_then(&mut *workflow);
            run_group(run, &newest, run, file.as_deref())
        })
        .collect();
    let others = suites
        .iter()
        .filter(|s| s["workflowRun"].is_null())
        .flat_map(|s| nodes(&s["checkRuns"]))
        .filter_map(check_job)
        .chain(contexts().filter_map(status_job))
        .collect();
    groups.extend(other_group(others));
    if groups.is_empty() {
        return None;
    }

    let author = string(&commit["author"]["user"]["login"])
        .or_else(|| string(&commit["author"]["name"]))
        .unwrap_or_else(|| "ghost".into());
    let avatar = string(&commit["author"]["avatarUrl"]);
    // Who started a workflow says more than who an app checks for.
    let creator = suites
        .iter()
        .filter(|s| !s["workflowRun"].is_null())
        .chain(&suites)
        .copied()
        .chain(contexts())
        .map(|s| &s["creator"])
        .find(|c| c["login"].is_string());
    Some(PipelineRun {
        sha: string(&commit["oid"])?,
        title: string(&commit["messageHeadline"]).unwrap_or_default(),
        url: checks_page(&commit["url"]),
        by: creator
            .and_then(|c| string(&c["login"]))
            .unwrap_or_else(|| author.clone()),
        by_avatar: creator.map_or_else(|| avatar.clone(), |c| string(&c["avatarUrl"])),
        author,
        avatar,
        created_at: suites
            .iter()
            .copied()
            .chain(contexts())
            .filter_map(|s| string(&s["createdAt"]))
            .min(),
        latest: commit["oid"] == *head,
        groups,
    })
}

/// The Actions run of a check suite, as the REST API gives it and with its jobs. `None` for the
/// suite of another app.
fn suite_run(suite: &Value) -> Option<Value> {
    let run = &suite["workflowRun"];
    run.is_object().then(|| {
        json!({
            "id": run["id"],
            "run_number": run["run_number"],
            "event": run["event"],
            "html_url": run["html_url"],
            "path": run["file"]["path"],
            "workflow_id": run["workflow"]["databaseId"],
            "name": run["workflow"]["name"],
            "status": suite["status"],
            "conclusion": suite["conclusion"],
            "jobs": suite["checkRuns"]["nodes"],
        })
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

/// Stands for a run without jobs: one that waits for them, or that failed before any, as with an
/// invalid workflow file.
fn unstarted_job(run: &Value, id: u64, status: JobStatus) -> PipelineJob {
    let failed = status == JobStatus::Failed;
    PipelineJob {
        id: format!("run:{id}"),
        name: if failed { "Couldn't start" } else { "No jobs" }.into(),
        status,
        url: string(&run["html_url"]),
        started_at: None,
        completed_at: None,
        steps: Vec::new(),
        summary: failed.then(|| "The workflow failed before running any job.".into()),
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
    fn lists_what_ran_for_each_commit() {
        let suite = |run: Value, checks: Value, at: &str| {
            json!({ "status": "COMPLETED", "conclusion": "SUCCESS", "createdAt": at,
                    "creator": { "login": "ana" }, "workflowRun": run, "checkRuns": { "nodes": checks } })
        };
        let actions = |id: u64| {
            json!({ "id": id, "run_number": id, "event": "pull_request",
                    "workflow": { "databaseId": 1, "name": "CI" } })
        };
        let check = |name: &str| json!({ "id": 9, "name": name, "status": "COMPLETED", "conclusion": "FAILURE" });
        let commit = |sha: &str, suites: Value| {
            json!({ "oid": sha, "messageHeadline": sha, "author": { "name": "Bo" },
                    "checkSuites": { "nodes": suites }, "status": null })
        };
        let old = commit("old", json!([suite(actions(1), json!([check("test")]), "2026-01-01T00:00:00Z")]));
        let quiet = commit("quiet", json!([suite(json!(null), json!([]), "2026-01-02T00:00:00Z")]));
        let head = commit(
            "head",
            json!([
                suite(actions(2), json!([check("test")]), "2026-01-03T00:00:00Z"),
                suite(actions(3), json!([]), "2026-01-03T00:01:00Z"),
                suite(json!(null), json!([check("preview")]), "2026-01-03T00:02:00Z"),
            ]),
        );
        let pull = json!({
            "headRefOid": "head",
            "commits": { "nodes": [{ "commit": quiet }, { "commit": head }] },
            "timelineItems": { "nodes": [{ "beforeCommit": old }, { "beforeCommit": null }] },
        });

        let runs = parse_runs(Path::new("/nowhere"), &pull);
        let shas: Vec<_> = runs.iter().map(|r| (r.sha.as_str(), r.latest)).collect();
        assert_eq!(shas, [("head", true), ("old", false)]);
        let groups: Vec<_> = runs[0].groups.iter().map(|g| (g.name.as_str(), g.number)).collect();
        assert_eq!(groups, [("CI", Some(3)), ("Other checks", None)]);
        // The newest run has no job of its own yet.
        assert_eq!(names(&runs[0].groups[0].stages), [vec!["No jobs"]]);
        assert_eq!(runs[1].groups[0].stages[0][0].status, JobStatus::Failed);
        assert_eq!((runs[1].by.as_str(), runs[1].author.as_str()), ("ana", "Bo"));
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
