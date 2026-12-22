import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CirclePlay,
  CircleSlash,
  CircleX,
  ExternalLink,
  RefreshCw,
  RotateCw,
  X,
} from "lucide-react";
import { gitPipeline, gitRerun, openLink } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { formatDuration } from "../../lib/turns";
import type { JobStatus, Pipeline, PipelineGroup, PipelineJob, PullRequest, RerunTarget } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";

/** GitHub takes a moment to show a rerun. */
const RERUN_RELOAD_MS = 3000;

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: "Queued",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
  manual: "Action required",
};

const STATUS_ICON = {
  queued: CircleDashed,
  passed: CircleCheck,
  failed: CircleX,
  cancelled: CircleSlash,
  skipped: CircleMinus,
  manual: CirclePlay,
} as const;

function StatusIcon({ status }: { status: JobStatus }) {
  const Icon = status === "running" ? null : STATUS_ICON[status];
  return (
    <span className={`job-status is-${status}`} role="img" aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]}>
      {Icon ? <Icon size={15} /> : <Spinner size={14} />}
    </span>
  );
}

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

interface PipelineDialogProps {
  rootId: string;
  pr: PullRequest;
  /** Called after each read, so the list's mark agrees. */
  onReloaded: () => void;
  onClose: () => void;
}

/** The checks of a pull request: a column per stage of each workflow, and a job's details. */
export function PipelineDialog({ rootId, pr, onReloaded, onClose }: PipelineDialogProps) {
  const [pipeline, setPipeline] = useState<Pipeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Selection | null>(null);
  /** The groups with a rerun request running. */
  const [busy, setBusy] = useState<string[]>([]);
  const dialog = useRef<HTMLDivElement>(null);
  /** The latest read; older answers are ignored. */
  const latest = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    try {
      const next = await gitPipeline(rootId, pr.number);
      if (latest.current !== mine) return;
      setPipeline(next);
      setError(null);
      onReloaded();
    } catch (e) {
      if (latest.current !== mine) return;
      setError(toAppError(e).message);
    }
    setLoading(false);
  }, [rootId, pr.number, onReloaded]);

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
  }, [load]);

  useEffect(() => dialog.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rerun = async (group: PipelineGroup, target: RerunTarget, matches: (job: PipelineJob) => boolean) => {
    // A read already on its way would undo the queued mark.
    latest.current++;
    setLoading(false);
    setBusy((ids) => [...ids, group.id]);
    setPipeline((p) => p && { ...p, groups: p.groups.map((g) => (g.id === group.id ? queued(g, matches) : g)) });
    const where = placeLabel(rootId, `#${pr.number}`);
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
  const url = pipeline?.url ?? pr.url;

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
              <div key={i} className="pipeline-column">
                {stage.map((j) => {
                  const rerunId = j.rerunId;
                  return (
                    <div key={j.id} className={`pipeline-job is-${j.status}${j === job ? " is-selected" : ""}`}>
                      <button
                        type="button"
                        className="pipeline-job-main"
                        aria-pressed={j === job}
                        title={j.name}
                        onClick={() => setSelected({ group: group.id, id: j.id, name: j.name })}
                      >
                        <StatusIcon status={j.status} />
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

  return createPortal(
    <div className="dialog-overlay" onClick={onClose}>
      <div
        ref={dialog}
        className="dialog pipeline-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Pipeline of #${pr.number}`}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="pipeline-head">
          <h3 className="truncate">{pr.title}</h3>
          <span className="text-3">#{pr.number}</span>
          <div className="flex-1" />
          <IconButton label="Refresh" disabled={loading} onClick={() => void load()}>
            {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
          </IconButton>
          <IconButton label={openLabel(url)} onClick={() => open(url)}>
            <ExternalLink size={14} />
          </IconButton>
          <IconButton label="Close" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </header>

        {error && (
          <div className="pipeline-note" role="alert">
            <span className="field-error">{error}</span>
            <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {!pipeline && !error && (
          <div className="pipeline-note">
            <Spinner size={18} />
          </div>
        )}
        {pipeline && pipeline.groups.length === 0 && <div className="pipeline-note text-3">No checks yet</div>}
        {pipeline && pipeline.groups.length > 0 && <div className="pipeline-body">{pipeline.groups.map(renderGroup)}</div>}

        {job && <JobDetails job={job} />}
      </div>
    </div>,
    document.body,
  );
}

function JobDetails({ job }: { job: PipelineJob }) {
  const { startedAt, completedAt, url } = job;
  const duration = startedAt && completedAt ? Date.parse(completedAt) - Date.parse(startedAt) : null;
  return (
    <section className="pipeline-details" aria-label="Job details">
      <header className="pipeline-group-head">
        <StatusIcon status={job.status} />
        <span className="truncate">{job.name}</span>
        <span className="text-3">
          {STATUS_LABEL[job.status]}
          {duration != null && job.status !== "queued" && job.status !== "skipped" ? ` · ${formatDuration(duration)}` : ""}
        </span>
        <div className="flex-1" />
        {url && (
          <button type="button" className="btn btn-sm" onClick={() => open(url)}>
            <ExternalLink size={13} />
            {openLabel(url)}
          </button>
        )}
      </header>
      {job.steps.length > 0 && (
        <ol className="pipeline-steps">
          {job.steps.map((step, i) => (
            <li key={i} className={`is-${step.status}`}>
              <StatusIcon status={step.status} />
              <span className="truncate">{step.name}</span>
            </li>
          ))}
        </ol>
      )}
      {job.summary && <p className="pipeline-summary">{job.summary}</p>}
    </section>
  );
}
