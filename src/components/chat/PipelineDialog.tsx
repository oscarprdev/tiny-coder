import { useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis, ExternalLink, Play, RotateCw, X } from "lucide-react";
import { gitPipeline, gitRerun, openLink } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { plainMarkdown } from "../../lib/githubMarkdown";
import { formatDuration } from "../../lib/turns";
import type { JobStatus, Pipeline, PipelineGroup, PipelineJob, RerunTarget } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Loading, Skeleton } from "../ui/Skeleton";
import { StatusMark, type Status } from "../ui/StatusMark";
import { Markdown } from "./Markdown";

/** GitHub takes a moment to show a rerun. */
const RERUN_RELOAD_MS = 3000;

const STATUS: Record<JobStatus, Status> = {
  queued: { tone: "none", label: "Queued", icon: Ellipsis },
  running: { tone: "wait", label: "Running", running: true },
  passed: { tone: "good", label: "Passed" },
  failed: { tone: "bad", label: "Failed" },
  cancelled: { tone: "none", label: "Cancelled", icon: X },
  skipped: { tone: "none", label: "Skipped" },
  manual: { tone: "wait", label: "Action required", icon: Play },
};

function openLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host === "github.com" ? "Open on GitHub" : `Open on ${host}`;
  } catch {
    return "Open link";
  }
}

function open(url: string) {
  void openLink(url).catch(reportError);
}

/**
 * The group with the jobs `matches` picks shown as queued, until GitHub says so itself.
 * GitHub refuses another rerun while the run goes, so none is offered.
 */
function queued(group: PipelineGroup, matches: (job: PipelineJob) => boolean): PipelineGroup {
  return {
    ...group,
    canRerun: false,
    stages: group.stages.map((stage) =>
      stage.map((job): PipelineJob => (matches(job) ? { ...job, status: "queued" } : job)),
    ),
  };
}

interface Selection {
  group: string;
  id: string;
  /** A rerun gives a job a new id; its name finds it again. */
  name: string;
}

interface PipelineTabProps {
  rootId: string;
  /** The pull request's number. */
  number: number;
  /** A new value reads the checks again. */
  refreshSeq: number;
  /** Called after each read, so the overview's mark agrees. */
  onReloaded: () => void;
}

/** The pull request dialog's Pipeline tab: a column per stage of each workflow, and a job's details. */
export function PipelineTab({ rootId, number, refreshSeq, onReloaded }: PipelineTabProps) {
  const [pipeline, setPipeline] = useState<Pipeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Selection | null>(null);
  /** The groups with a rerun request running. */
  const [busy, setBusy] = useState<string[]>([]);
  /** The latest read; older answers are ignored. */
  const latest = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    try {
      const next = await gitPipeline(rootId, number);
      if (latest.current !== mine) return;
      setPipeline(next);
      setError(null);
      onReloaded();
    } catch (e) {
      if (latest.current !== mine) return;
      setError(toAppError(e).message);
    }
    setLoading(false);
  }, [rootId, number, onReloaded]);

  useEffect(() => {
    alive.current = true;
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      latest.current++;
      window.clearTimeout(timer.current);
      window.removeEventListener("focus", onFocus);
    };
  }, [load, refreshSeq]);

  const rerun = async (group: PipelineGroup, target: RerunTarget, matches: (job: PipelineJob) => boolean) => {
    // A read already on its way would undo the queued mark.
    latest.current++;
    setLoading(false);
    setBusy((ids) => [...ids, group.id]);
    setPipeline((p) => p && { ...p, groups: p.groups.map((g) => (g.id === group.id ? queued(g, matches) : g)) });
    const where = placeLabel(rootId, `#${number}`);
    try {
      await gitRerun(rootId, target);
      useToasts.getState().show("Rerun requested", where);
      if (alive.current) {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void load(), RERUN_RELOAD_MS);
      }
    } catch (e) {
      reportError(e, `Rerun failed · ${where}`);
      if (alive.current) void load();
    } finally {
      setBusy((ids) => ids.filter((id) => id !== group.id));
    }
  };

  const selectedJobs = pipeline?.groups.find((g) => g.id === selected?.group)?.stages.flat() ?? [];
  const job = selectedJobs.find((j) => j.id === selected?.id) ?? selectedJobs.find((j) => j.name === selected?.name);

  const renderGroup = (group: PipelineGroup) => {
    const jobs = group.stages.flat();
    const waiting = busy.includes(group.id);
    const runId = group.runId;
    return (
      <section key={group.id} className="pipeline-group" aria-label={group.name}>
        <header className="pipeline-group-head">
          <span className="truncate">{group.name}</span>
          {group.url && (
            <IconButton label={openLabel(group.url)} size="sm" onClick={() => open(group.url!)}>
              <ExternalLink size={13} />
            </IconButton>
          )}
          <div className="flex-1" />
          {group.canRerun && runId != null && (
            <>
              {jobs.some((j) => j.status === "failed") && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={waiting}
                  onClick={() => void rerun(group, { kind: "failedJobs", id: runId }, (j) => j.status === "failed")}
                >
                  Rerun failed
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={waiting}
                onClick={() => void rerun(group, { kind: "run", id: runId }, () => true)}
              >
                Rerun all
              </button>
            </>
          )}
        </header>
        {jobs.length === 0 ? (
          <span className="text-3">No jobs</span>
        ) : (
          <div className="pipeline-graph">
            {group.stages.map((stage, i) => (
              <div key={i} className="pipeline-column fade-list">
                {stage.map((j) => {
                  const rerunId = j.rerunId;
                  return (
                    <div key={j.id} className={`pipeline-job status-chip is-${STATUS[j.status].tone}${j === job ? " is-selected" : ""}`}>
                      <button
                        type="button"
                        className="pipeline-job-main"
                        aria-pressed={j === job}
                        title={j.name}
                        onClick={() => setSelected({ group: group.id, id: j.id, name: j.name })}
                      >
                        <StatusMark {...STATUS[j.status]} />
                        <span className="truncate">{j.name}</span>
                      </button>
                      {rerunId != null && (
                        <IconButton
                          label="Rerun job"
                          size="sm"
                          className="pipeline-rerun"
                          disabled={waiting || !group.canRerun}
                          onClick={() => void rerun(group, { kind: "job", id: rerunId }, (other) => other.id === j.id)}
                        >
                          <RotateCw size={12} />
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
    <>
      {error && (
        <div className="pull-note" role="alert">
          <span className="field-error">{error}</span>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {!pipeline && !error && <PipelineSkeleton />}
      {pipeline && pipeline.groups.length === 0 && <div className="pull-note text-3">No checks yet</div>}
      {pipeline && pipeline.groups.length > 0 && <div className="pipeline-body fade-list">{pipeline.groups.map(renderGroup)}</div>}

      {job && <JobDetails key={job.id} job={job} />}
    </>
  );
}

/** A workflow of two stages and a lone check, in the boxes the real ones come in. */
function PipelineSkeleton() {
  return (
    <Loading label="Loading checks" className="pipeline-body fade-list">
      {[
        { name: 96, stages: [[112, 84], [128]] },
        { name: 64, stages: [[120]] },
      ].map(({ name, stages }) => (
        <div key={name} className="pipeline-group">
          <div className="pipeline-group-head">
            <Skeleton width={name} />
          </div>
          <div className="pipeline-graph">
            {stages.map((stage) => (
              <div key={stage[0]} className="pipeline-column fade-list">
                {stage.map((width) => (
                  <div key={width} className="pipeline-job status-chip is-none">
                    <div className="pipeline-job-main">
                      <Skeleton width={16} height={16} round />
                      <Skeleton width={width} />
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </Loading>
  );
}

function JobDetails({ job }: { job: PipelineJob }) {
  const { startedAt, completedAt, url } = job;
  const duration = startedAt && completedAt ? Date.parse(completedAt) - Date.parse(startedAt) : null;
  return (
    <section className="pipeline-details" aria-label="Job details">
      <header className="pipeline-group-head">
        <StatusMark {...STATUS[job.status]} />
        <span className="truncate">{job.name}</span>
        <span className="text-3">
          {STATUS[job.status].label}
          {duration != null && job.status !== "queued" && job.status !== "skipped" ? ` · ${formatDuration(duration)}` : ""}
        </span>
        <div className="flex-1" />
        {url && (
          <button type="button" className="md-link out-link" onClick={() => open(url)}>
            {openLabel(url)}
            <ExternalLink size={12} />
          </button>
        )}
      </header>
      {job.steps.length > 0 && (
        <ol className="pipeline-steps fade-list">
          {job.steps.map((step, i) => (
            <li key={i} className={`is-${step.status}`}>
              <StatusMark {...STATUS[step.status]} size={14} />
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
    </section>
  );
}
