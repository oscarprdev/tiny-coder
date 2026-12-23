//! Picks who answers for a folder's pull requests by its `origin`: GitHub's, or GitLab's merge
//! requests on gitlab.com and the connected host. Plain Rust, no Tauri types.

use std::path::Path;
use std::sync::Arc;

use crate::error::AppResult;
use crate::models::{
    Conversation, Forge, MergeMethod, NewPullRequest, PipelineGroup, PipelineRun, PullAction,
    PullCommit, PullEdit, PullField, PullRequest, PullRequestDetails, PullRequestOptions,
    PullRequestPlan, RunAction,
};
use crate::services::gitlab::Gitlab;
use crate::services::gitlab_pulls::GitlabPullRequests;
use crate::services::pulls::{GithubPullRequests, PullRequestProvider};
use crate::services::remote;

pub struct RoutedPullRequests {
    github: GithubPullRequests,
    gitlab: GitlabPullRequests,
    /// Says which host is a GitLab besides gitlab.com.
    connection: Arc<Gitlab>,
}

impl RoutedPullRequests {
    pub fn new(connection: Arc<Gitlab>) -> Self {
        Self {
            github: GithubPullRequests,
            gitlab: GitlabPullRequests::new(connection.clone()),
            connection,
        }
    }

    fn forge(&self, root: &Path) -> Option<Forge> {
        remote::forge(root, self.connection.host().as_deref())
    }

    /// Any other remote goes to GitHub's, which finds nothing there.
    fn of(&self, root: &Path) -> &dyn PullRequestProvider {
        match self.forge(root) {
            Some(Forge::Gitlab) => &self.gitlab,
            _ => &self.github,
        }
    }
}

impl PullRequestProvider for RoutedPullRequests {
    fn for_branch(&self, root: &Path, branch: &str) -> AppResult<Vec<PullRequest>> {
        self.of(root).for_branch(root, branch)
    }

    fn merged(&self, root: &Path, branch: &str) -> AppResult<Option<u64>> {
        self.of(root).merged(root, branch)
    }

    fn details(&self, root: &Path, number: u64) -> AppResult<PullRequestDetails> {
        self.of(root).details(root, number)
    }

    fn commits(&self, root: &Path, number: u64) -> AppResult<Vec<PullCommit>> {
        self.of(root).commits(root, number)
    }

    fn options(&self, root: &Path) -> AppResult<PullRequestOptions> {
        self.of(root).options(root)
    }

    fn edit(&self, root: &Path, number: u64, edit: PullEdit) -> AppResult<()> {
        self.of(root).edit(root, number, edit)
    }

    fn set_field(
        &self,
        root: &Path,
        number: u64,
        field: PullField,
        name: &str,
        on: bool,
    ) -> AppResult<()> {
        self.of(root).set_field(root, number, field, name, on)
    }

    fn conversation(&self, root: &Path, number: u64) -> AppResult<Conversation> {
        self.of(root).conversation(root, number)
    }

    fn comment(
        &self,
        root: &Path,
        number: u64,
        body: &str,
        thread: Option<&str>,
    ) -> AppResult<Option<String>> {
        self.of(root).comment(root, number, body, thread)
    }

    fn resolve(&self, root: &Path, number: u64, thread: &str, resolved: bool) -> AppResult<()> {
        self.of(root).resolve(root, number, thread, resolved)
    }

    fn act(&self, root: &Path, number: u64, action: PullAction) -> AppResult<()> {
        self.of(root).act(root, number, action)
    }

    fn merge(&self, root: &Path, number: u64, method: MergeMethod, sha: &str) -> AppResult<()> {
        self.of(root).merge(root, number, method, sha)
    }

    fn pipelines(&self, root: &Path, number: u64) -> AppResult<Vec<PipelineRun>> {
        self.of(root).pipelines(root, number)
    }

    fn pipeline(&self, root: &Path, number: u64, sha: &str) -> AppResult<Vec<PipelineGroup>> {
        self.of(root).pipeline(root, number, sha)
    }

    fn act_on_run(&self, root: &Path, action: RunAction) -> AppResult<()> {
        self.of(root).act_on_run(root, action)
    }

    fn plan(&self, root: &Path, branch: &str) -> AppResult<PullRequestPlan> {
        let mut plan = self.of(root).plan(root, branch)?;
        if self.forge(root).is_none() {
            plan.blocker = Some("No GitHub or GitLab remote".into());
        }
        Ok(plan)
    }

    fn create(
        &self,
        root: &Path,
        branch: &str,
        pull: &NewPullRequest,
    ) -> AppResult<Option<String>> {
        self.of(root).create(root, branch, pull)
    }
}
