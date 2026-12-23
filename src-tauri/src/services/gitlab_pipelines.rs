//! The pipelines of a GitLab merge request: what ran for each commit, with a column of jobs for
//! each stage, and running them again or stopping them. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::thread;

use serde_json::{json, Value};

use crate::error::AppResult;
use crate::models::{JobStatus, PipelineGroup, PipelineJob, PipelineRun, PullCommit, RunAction};
use crate::services::gitlab_pulls::{commit, Project};

/// Most pipelines of a merge request that are read, the newest ones.
const MAX_PIPELINES: usize = 20;

/// A pipeline with its jobs.
struct Read {
    pipeline: Value,
    jobs: Vec<Value>,
    /// The jobs that start other pipelines.
    bridges: Vec<Value>,
    /// It is in the project of `origin`, the only one written to.
    own: bool,
}

/// What ran for each commit of merge request `number`, newest first.
pub(crate) fn runs(project: &Project, number: u64) -> AppResult<Vec<PipelineRun>> {
    read(project, number, None)
}

/// What ran for commit `sha` of merge request `number`.
pub(crate) fn of_commit(
    project: &Project,
    number: u64,
    sha: &str,
) -> AppResult<Vec<PipelineGroup>> {
    let runs = read(project, number, Some(sha))?;
    Ok(runs.into_iter().flat_map(|run| run.groups).collect())
}

/// GitLab only runs again what failed or was cancelled, for a pipeline or a job.
pub(crate) fn act(project: &Project, action: RunAction) -> AppResult<()> {
    let tail = match action {
        RunAction::Rerun { id } | RunAction::RerunFailed { id } => format!("/pipelines/{id}/retry"),
        RunAction::RerunJob { id } => format!("/jobs/{id}/retry"),
        RunAction::Stop { id } => format!("/pipelines/{id}/cancel"),
    };
    project
        .client
        .post(&project.api(&tail), &json!({}))
        .map(|_| ())
}

fn read(project: &Project, number: u64, only: Option<&str>) -> AppResult<Vec<PipelineRun>> {
    let request = project.request(number)?;
    let commits: HashMap<String, PullCommit> = project
        .client
        .get_all(&project.mr_api(number, "/commits"), &[])
        .unwrap_or_default()
        .iter()
        .filter_map(|c| commit(project, c))
        .map(|c| (c.sha.clone(), c))
        .collect();
    let listed = project.client.get(
        &project.mr_api(number, "/pipelines"),
        &[("per_page", "100")],
    )?;
    let listed = listed.as_array().map(Vec::as_slice).unwrap_or_default();

    // The pipelines of each commit, both in the order listed.
    let mut found: Vec<(String, Vec<&Value>)> = Vec::new();
    for pipeline in listed.iter().take(MAX_PIPELINES) {
        let Some(sha) = ran_for(project, number, pipeline, &commits) else {
            continue;
        };
        if only.is_some_and(|only| only != sha) {
            continue;
        }
        match found.iter_mut().find(|(known, _)| *known == sha) {
            Some((_, pipelines)) => pipelines.push(pipeline),
            None => found.push((sha, vec![pipeline])),
        }
    }

    let mut runs = Vec::with_capacity(found.len());
    for (sha, pipelines) in found {
        let reads = thread::scope(|scope| {
            let reads: Vec<_> = pipelines
                .iter()
                .map(|pipeline| scope.spawn(|| read_pipeline(project, &request, pipeline)))
                .collect();
            reads
                .into_iter()
                .filter_map(|read| read.join().ok())
                .collect::<AppResult<Vec<Read>>>()
        })?;
        let several = reads.len() > 1;
        let commit = commits.get(&sha).cloned().unwrap_or_else(|| {
            let read = project
                .client
                .get(&project.api(&format!("/repository/commits/{sha}")), &[]);
            read.ok()
                .and_then(|v| commit(project, &v))
                .unwrap_or_else(|| PullCommit {
                    sha: sha.clone(),
                    title: String::new(),
                    author: "ghost".into(),
                    avatar: None,
                    committed_at: String::new(),
                    url: project.web(&format!("/-/commit/{sha}")),
                })
        });
        let starter = reads
            .iter()
            .flat_map(|r| r.jobs.iter().chain(&r.bridges))
            .find_map(|job| job["user"]["username"].as_str());
        runs.push(PipelineRun {
            by: starter.map_or_else(|| commit.author.clone(), String::from),
            by_avatar: None,
            created_at: reads
                .iter()
                .filter_map(|r| r.pipeline["created_at"].as_str())
                .min()
                .map(String::from),
            latest: request["sha"].as_str() == Some(&sha),
            groups: reads
                .iter()
                .filter_map(|read| group(project, read, several))
                .collect(),
            commit,
        });
    }
    runs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(runs)
}

/// The merge request's commit a pipeline ran for. One on the merged result, or on a merge train,
/// ran on a commit GitLab made, whose parents tell which.
fn ran_for(
    project: &Project,
    number: u64,
    pipeline: &Value,
    commits: &HashMap<String, PullCommit>,
) -> Option<String> {
    let sha = pipeline["sha"].as_str()?.to_string();
    let merged = pipeline["ref"].as_str().is_some_and(|r| {
        r.starts_with(&format!("refs/merge-requests/{number}/"))
            && (r.ends_with("/merge") || r.ends_with("/train"))
    });
    if !merged || commits.contains_key(&sha) {
        return Some(sha);
    }
    let made = project
        .client
        .get(&project.api(&format!("/repository/commits/{sha}")), &[])
        .unwrap_or_default();
    let parents: Vec<&str> = made["parent_ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let source = parents
        .iter()
        .find(|parent| commits.contains_key(**parent))
        // The target comes first, then what was merged into it.
        .or_else(|| parents.get(1));
    Some(source.map_or(sha, |parent| parent.to_string()))
}

fn read_pipeline(project: &Project, request: &Value, pipeline: &Value) -> AppResult<Read> {
    let in_project = pipeline["project_id"].as_u64();
    let own = in_project.is_none() || in_project == request["target_project_id"].as_u64();
    let base = match in_project {
        Some(id) if !own => format!("/projects/{id}"),
        _ => project.api(""),
    };
    let id = pipeline["id"].as_u64().unwrap_or_default();
    let jobs = project.client.get_all(
        &format!("{base}/pipelines/{id}/jobs"),
        &[("include_retried", "true")],
    );
    // A fork's may not be readable; its status is still known.
    let jobs = if own { jobs? } else { jobs.unwrap_or_default() };
    let bridges = project
        .client
        .get_all(&format!("{base}/pipelines/{id}/bridges"), &[])
        .unwrap_or_default();
    Ok(Read {
        pipeline: pipeline.clone(),
        jobs,
        bridges,
        own,
    })
}

fn job_status(status: &Value) -> JobStatus {
    match status.as_str() {
        Some("success") => JobStatus::Passed,
        Some("failed") => JobStatus::Failed,
        Some("running" | "canceling") => JobStatus::Running,
        Some("canceled") => JobStatus::Cancelled,
        Some("skipped") => JobStatus::Skipped,
        Some("manual") => JobStatus::Manual,
        _ => JobStatus::Queued,
    }
}

/// The jobs in a column for each stage, the latest try of each.
fn stages(project: &Project, read: &Read) -> Vec<Vec<PipelineJob>> {
    let id = |job: &Value| job["id"].as_u64().unwrap_or_default();
    let tagged = read
        .jobs
        .iter()
        .map(|job| (job, false))
        .chain(read.bridges.iter().map(|job| (job, true)));
    let mut all: Vec<(&Value, bool)> = tagged.collect();
    // Jobs are made in the order of their stages, so the first tries tell that order.
    all.sort_by_key(|(job, _)| id(job));
    let mut stages: Vec<(&str, Vec<(&str, &Value, bool)>)> = Vec::new();
    for (job, bridge) in all {
        let stage = job["stage"].as_str().unwrap_or_default();
        let name = job["name"].as_str().unwrap_or("job");
        let at = stages
            .iter()
            .position(|(known, _)| *known == stage)
            .unwrap_or_else(|| {
                stages.push((stage, Vec::new()));
                stages.len() - 1
            });
        let column = &mut stages[at].1;
        match column.iter_mut().find(|(known, ..)| *known == name) {
            Some(known) => *known = (name, job, bridge),
            None => column.push((name, job, bridge)),
        }
    }
    let shown = |(name, job, bridge): (&str, &Value, bool)| {
        let status = job_status(&job["status"]);
        let over = matches!(
            status,
            JobStatus::Passed | JobStatus::Failed | JobStatus::Cancelled
        );
        let text = |key: &str| job[key].as_str().map(String::from);
        PipelineJob {
            id: id(job).to_string(),
            name: name.to_string(),
            status,
            url: project.own_url(&job["web_url"]),
            started_at: text("started_at"),
            completed_at: text("finished_at"),
            steps: Vec::new(),
            summary: (status == JobStatus::Failed && job["allow_failure"] == true)
                .then(|| "Allowed to fail".to_string()),
            rerun_id: (read.own && !bridge && over).then(|| id(job)),
        }
    };
    stages
        .into_iter()
        .map(|(_, column)| column.into_iter().map(shown).collect())
        .collect()
}

/// A pipeline as one group; `several` names what set it off, to tell them apart.
fn group(project: &Project, read: &Read, several: bool) -> Option<PipelineGroup> {
    let pipeline = &read.pipeline;
    let id = pipeline["id"].as_u64()?;
    let status = job_status(&pipeline["status"]);
    let active = matches!(status, JobStatus::Queued | JobStatus::Running);
    let name = match pipeline["name"].as_str().filter(|n| !n.is_empty()) {
        Some(name) => name.to_string(),
        None if !several => "Pipeline".to_string(),
        None => match pipeline["source"].as_str() {
            Some("merge_request_event") => "Merge request pipeline".to_string(),
            Some("push") => "Branch pipeline".to_string(),
            _ => "Pipeline".to_string(),
        },
    };
    let url = project
        .own_url(&pipeline["web_url"])
        .or_else(|| read.own.then(|| project.web(&format!("/-/pipelines/{id}"))));
    let mut stages = stages(project, read);
    if stages.is_empty() {
        stages.push(vec![PipelineJob {
            id: format!("pipeline:{id}"),
            name: name.clone(),
            status,
            url: url.clone(),
            started_at: None,
            completed_at: None,
            steps: Vec::new(),
            summary: None,
            rerun_id: None,
        }]);
    }
    Some(PipelineGroup {
        id: format!("pipeline:{id}"),
        name,
        number: Some(id),
        url,
        run_id: read.own.then_some(id),
        can_rerun: !active,
        stages,
    })
}
