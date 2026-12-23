import { useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis, ExternalLink, Play, RefreshCw, RotateCw, Timer, X } from "lucide-react";
import { gitPipeline, openLink } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { FORGES } from "../../lib/forge";
import { plainMarkdown } from "../../lib/githubMarkdown";
import { timeAgo } from "../../lib/links";
import { groupLabel, isActive, jobsOf, overall, workTime } from "../../lib/pipeline";
import { formatDuration } from "../../lib/turns";
import type { JobStatus, PipelineGroup, PipelineJob, PipelineRun, RunAction } from "../../lib/types";
import { useForge } from "../../store/forge";
import { reportError } from "../../store/toasts";
import { Markdown } from "../chat/Markdown";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import { StatusMark, type Status } from "../ui/StatusMark";
import { shortSha } from "./CommitDialog";
import { CommitSha } from "./CommitSha";
import { useRunActions } from "./useRunActions";

export const JOB_STATUS: Record<JobStatus, Status> = {
  queued: { tone: "none", label: "Queued", icon: Ellipsis },
  running: { tone: "wait", label: "Running", running: true },
  passed: { tone: "good", label: "Passed" },
  failed: { tone: "bad", label: "Failed" },
  cancelled: { tone: "none", label: "Cancelled", icon: X },
  skipped: { tone: "none", label: "Skipped" },
  manual: { tone: "wait", label: "Action required", icon: Play },
};

export function openLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const known = Object.values(FORGES).find((forge) => host === `${forge.id}.com`);
    return known?.openLabel ?? `Open on ${host}`;
  } catch {
    return "Open link";
  }
}

export function openUrl(url: string) {
  void openLink(url).catch(reportError);
}

interface Selection {
  group: string;
  id: string;
  /** A rerun gives a job a new id; its name finds it again. */
  name: string;
}

interface PipelineDialogProps {
  rootId: string;
  /** The pull request's number. */
  number: number;
  run: PipelineRun;
  /** Called when a read says something else than `run`, so the list and the overview agree. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}

/** What ran for one commit: a column per stage of each workflow, and a job's details. */
export function PipelineDialog({ rootId, number, run, onChanged, onClose }: PipelineDialogProps) {
  const { sha, title, url, by, byAvatar, createdAt } = run;
  /** The list already knows the jobs; reading them adds their steps and what they say. */
  const [known, setKnown] = useState(run.groups);
  const [read, setRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Selection | null>(null);
  /** The latest read; older answers are ignored. */
  const latest = useRef(0);
  const listed = useRef(run.groups);
  useEffect(() => {
    listed.current = run.groups;
  });

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    try {
      const next = await gitPipeline(rootId, number, sha);
      if (latest.current !== mine) return;
      setKnown(next);
      setRead(true);
      setError(null);
      if (overall(jobsOf(next)) !== overall(jobsOf(listed.current))) void onChanged();
    } catch (e) {
      if (latest.current !== mine) return;
      setError(toAppError(e).message);
    }
    setLoading(false);
  }, [rootId, number, sha, onChanged]);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      latest.current++;
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  // Goes on when this closes: the list under it shows the run too.
  const reload = async () => {
    await load();
    await onChanged();
  };
  const actions = useRunActions(rootId, number, reload);
  const forge = useForge(rootId);
  const groups = known.map(actions.shown);

  const jobs = jobsOf(groups);
  const { label, ...mark } = JOB_STATUS[overall(jobs)];
  const duration = workTime(jobs);
  const selectedJobs = groups.find((g) => g.id === selected?.group)?.stages.flat() ?? [];
  const job = selectedJobs.find((j) => j.id === selected?.id) ?? selectedJobs.find((j) => j.name === selected?.name);

  const renderGroup = (group: PipelineGroup) => {
    const jobs = group.stages.flat();
    const asked = actions.asked(group);
    const waiting = asked !== null;
    const runId = group.runId;
    const act = (kind: RunAction["kind"], id: number) => void actions.act(group, { kind, id });
    return (
      <section key={group.id} className="pipeline-group" aria-label={group.name}>
        <header className="pipeline-group-head">
          <span className="truncate">{groupLabel(group)}</span>
          {group.url && (
            <IconButton label={openLabel(group.url)} size="sm" onClick={() => openUrl(group.url!)}>
              <ExternalLink size={13} />
            </IconButton>
          )}
          <div className="flex-1" />
          {runId !== null &&
            (isActive(group) ? (
              <Button className="btn btn-sm is-stop" busy={asked?.kind === "stop"} disabled={waiting} onClick={() => act("stop", runId)}>
                Stop
              </Button>
            ) : (
              <>
                {(asked?.kind === "rerunFailed" ||
                  jobs.some((j) => j.status === "failed" || (!forge.rerunsAll && j.status === "cancelled"))) && (
                  <Button className="btn btn-sm" busy={asked?.kind === "rerunFailed"} disabled={waiting} onClick={() => act("rerunFailed", runId)}>
                    Rerun failed
                  </Button>
                )}
                {forge.rerunsAll && (
                  <Button className="btn btn-sm" busy={asked?.kind === "rerun"} disabled={waiting} onClick={() => act("rerun", runId)}>
                    Rerun all
                  </Button>
                )}
              </>
            ))}
        </header>
        {jobs.length === 0 ? (
          <span className="text-3">No jobs</span>
        ) : (
          <div className="pipeline-graph">
            {group.stages.map((stage, i) => (
              <div key={i} className={`pipeline-column fade-list is-${JOB_STATUS[overall(stage)].tone}`}>
                {stage.map((j) => {
                  const rerunId = j.rerunId;
                  return (
                    <div key={j.id} className={`pipeline-job status-chip is-${JOB_STATUS[j.status].tone}${j === job ? " is-selected" : ""}`}>
                      <button
                        type="button"
                        className="pipeline-job-main"
                        aria-pressed={j === job}
                        title={j.name}
                        onClick={() => setSelected({ group: group.id, id: j.id, name: j.name })}
                      >
                        <StatusMark {...JOB_STATUS[j.status]} />
                        <span className="truncate">{j.name}</span>
                      </button>
                      {rerunId != null && (
                        <IconButton
                          label="Rerun job"
                          size="sm"
                          className="pipeline-rerun"
                          disabled={waiting || !group.canRerun}
                          onClick={() => act("rerunJob", rerunId)}
                        >
                          {asked?.kind === "rerunJob" && asked.id === rerunId ? <Spinner size={12} /> : <RotateCw size={12} />}
                        </IconButton>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  };

  return (
    <Sheet label={`Pipeline of ${shortSha(sha)}`} onClose={onClose}>
      {(close) => (
        <>
          <header className="pull-head">
            <div className="pull-title">
              <h3 className="truncate" title={title}>
                {title}
              </h3>
              <div className="flex-1" />
              <IconButton label={forge.openLabel} onClick={() => openUrl(forge.checksUrl(url))}>
                <ExternalLink size={14} />
              </IconButton>
              <IconButton label="Refresh" disabled={loading} onClick={() => void load()}>
                {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
              </IconButton>
              <IconButton label="Close" shortcut="Esc" onClick={close}>
                <X size={15} />
              </IconButton>
            </div>
            <div className="pull-meta">
              <span className={`status-chip is-${mark.tone}`}>
                <StatusMark {...mark} />
                {label}
              </span>
              <CommitSha sha={sha} />
              <span className="pull-opened text-2">
                <Avatar name={by} url={byAvatar} />
                <span className="truncate">
                  <b>{by}</b> ran it{" "}
                  {createdAt && (
                    <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>
                      {timeAgo(createdAt)}
                    </time>
                  )}
                </span>
              </span>
              {duration !== null && (
                <span className="run-fact" title="How long it ran">
                  <Timer size={13} />
                  {formatDuration(duration)}
                </span>
              )}
            </div>
          </header>

          <div className="pull-body is-pipeline">
            {error && (
              <div className="pull-note" role="alert">
                <span className="field-error">{error}</span>
                <Button className="btn btn-sm" busy={loading} onClick={() => void load()}>
                  Retry
                </Button>
              </div>
            )}
            <FadeScroll className="pipeline-body fade-list">{groups.map(renderGroup)}</FadeScroll>
            {job && <JobDetails key={job.id} job={job} pending={!read && !error} />}
          </div>
        </>
      )}
    </Sheet>
  );
}

/** `pending` while its steps and its summary are still read. */
function JobDetails({ job, pending }: { job: PipelineJob; pending: boolean }) {
  const { startedAt, completedAt, url } = job;
  const duration = startedAt && completedAt ? Date.parse(completedAt) - Date.parse(startedAt) : null;
  return (
    <section className="pipeline-details" aria-label="Job details">
      {/* The box has a background, which the fade would take along: what scrolls is inside. */}
      <FadeScroll padding={10} top={10} className="pipeline-details-scroll">
        <header className="pipeline-group-head">
          <StatusMark {...JOB_STATUS[job.status]} />
          <span className="truncate">{job.name}</span>
          <span className="text-3">
            {JOB_STATUS[job.status].label}
            {duration != null && job.status !== "queued" && job.status !== "skipped" ? ` · ${formatDuration(duration)}` : ""}
          </span>
          <div className="flex-1" />
          {url && (
            <button type="button" className="md-link out-link" onClick={() => openUrl(url)}>
              {openLabel(url)}
              <ExternalLink size={12} />
            </button>
          )}
        </header>
        {pending && (
          <Loading label="Loading job details">
            <SkeletonText widths={["34%", "46%", "28%"]} line={24} />
          </Loading>
        )}
        {job.steps.length > 0 && (
          <ol className="pipeline-steps fade-list">
            {job.steps.map((step, i) => (
              <li key={i} className={`is-${step.status}`}>
                <StatusMark {...JOB_STATUS[step.status]} size={14} />
                <span className="truncate">{step.name}</span>
              </li>
            ))}
          </ol>
        )}
        {job.summary && (
          <div className="pipeline-summary pull-text">
            <Markdown text={plainMarkdown(job.summary)} />
          </div>
        )}
      </FadeScroll>
    </section>
  );
}
