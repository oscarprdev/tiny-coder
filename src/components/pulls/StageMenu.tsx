import { ExternalLink, RotateCw, Square } from "lucide-react";
import { groupLabel, isActive, overall, workTime } from "../../lib/pipeline";
import { formatDuration } from "../../lib/turns";
import type { PipelineGroup, PipelineJob } from "../../lib/types";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { Menu, type MenuAnchor } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { StatusMark } from "../ui/StatusMark";
import { useTooltip } from "../ui/Tooltip";
import { JOB_STATUS, openLabel, openUrl } from "./PipelineDialog";
import type { RunActions } from "./useRunActions";

/** "CI #42 · test, lint · Passed", without listing the many of a matrix. */
function stageLabel(group: PipelineGroup, stage: PipelineJob[]): string {
  const names = stage.slice(0, 4).map((job) => job.name);
  if (stage.length > names.length) names.push(`${stage.length - names.length} more`);
  return `${groupLabel(group)} · ${names.join(", ")} · ${JOB_STATUS[overall(stage)].label}`;
}

interface StageBubbleProps {
  group: PipelineGroup;
  stage: PipelineJob[];
  onOpen: (anchor: DOMRect) => void;
}

/** A stage of a workflow: its status, its name on hover, and its jobs on a click. */
export function StageBubble({ group, stage, onOpen }: StageBubbleProps) {
  const name = stageLabel(group, stage);
  const { handlers, tooltip } = useTooltip(name);
  const { label: _, ...mark } = JOB_STATUS[overall(stage)];
  return (
    <>
      <button
        type="button"
        className={`stage-bubble is-${mark.tone}`}
        aria-label={name}
        aria-haspopup="menu"
        {...handlers}
        onClick={(e) => onOpen(e.currentTarget.getBoundingClientRect())}
      >
        <StatusMark {...mark} />
      </button>
      {tooltip}
    </>
  );
}

interface StageMenuProps {
  group: PipelineGroup;
  /** Which of the group's stages. */
  index: number;
  anchor: MenuAnchor;
  actions: RunActions;
  onClose: () => void;
}

/** The jobs of a stage, each with how it went and what can be done to it. */
export function StageMenu({ group, index, anchor, actions, onClose }: StageMenuProps) {
  const count = group.stages.length;
  return (
    <Menu anchor={anchor} width={300} className="stage-menu" onClose={onClose}>
      <header>
        <b className="truncate">{groupLabel(group)}</b>
        {count > 1 && (
          <span className="text-2">
            Stage {index + 1} of {count}
          </span>
        )}
      </header>
      <FadeScroll padding={4} top={4} className="stage-jobs">
        {group.stages[index]?.map((job) => (
          <Job key={job.id} group={group} job={job} actions={actions} />
        ))}
      </FadeScroll>
    </Menu>
  );
}

function Job({ group, job, actions }: { group: PipelineGroup; job: PipelineJob; actions: RunActions }) {
  const { label, ...mark } = JOB_STATUS[job.status];
  const duration = workTime([job]);
  const { url } = job;
  return (
    <div className="stage-job">
      <span className={`stage-bubble is-${mark.tone}`}>
        <StatusMark {...mark} />
      </span>
      <span className="stage-job-text">
        <span className="truncate" title={job.name}>
          {job.name}
        </span>
        <span className={`stage-job-status is-${mark.tone}`}>
          {label}
          {duration !== null && <span className="text-2"> · {formatDuration(duration)}</span>}
        </span>
      </span>
      {url && (
        <IconButton label={openLabel(url)} onClick={() => openUrl(url)}>
          <ExternalLink size={13} />
        </IconButton>
      )}
      <JobAction group={group} job={job} actions={actions} />
    </div>
  );
}

/** Stops the run while the job waits or runs, and runs the job again once the run is over. */
function JobAction({ group, job, actions }: { group: PipelineGroup; job: PipelineJob; actions: RunActions }) {
  const { runId } = group;
  if (runId === null) return null;
  const asked = actions.asked(group);
  if (asked) {
    return (
      <IconButton label={asked.kind === "stop" ? "Stopping" : "Rerun requested"} aria-disabled>
        <Spinner size={13} />
      </IconButton>
    );
  }
  if (!isActive(group)) {
    const { rerunId } = job;
    if (rerunId === null && !actions.rerunsAll) return null;
    return (
      <IconButton
        label={rerunId === null ? "Rerun all" : "Rerun job"}
        onClick={() => void actions.act(group, rerunId === null ? { kind: "rerun", id: runId } : { kind: "rerunJob", id: rerunId })}
      >
        <RotateCw size={13} />
      </IconButton>
    );
  }
  if (job.status === "running" || job.status === "queued" || job.status === "manual") {
    return (
      <IconButton label={`Stop ${groupLabel(group)}`} className="is-stop" onClick={() => void actions.act(group, { kind: "stop", id: runId })}>
        <Square size={11} fill="currentColor" />
      </IconButton>
    );
  }
  return (
    <IconButton label="Rerun once the run is over" aria-disabled>
      <RotateCw size={13} />
    </IconButton>
  );
}
