import { useCallback, useState } from "react";
import { Calendar, Timer } from "lucide-react";
import { timeAgo } from "../../lib/links";
import { groupLabel, jobsOf, overall, workTime } from "../../lib/pipeline";
import { formatDuration } from "../../lib/turns";
import type { PipelineRun } from "../../lib/types";
import type { Remote } from "../../lib/useRemote";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { HoverList } from "../ui/HoverList";
import { Loading, Skeleton } from "../ui/Skeleton";
import type { MenuAnchor } from "../ui/Menu";
import { StatusMark } from "../ui/StatusMark";
import { CommitDialog, shortSha } from "./CommitDialog";
import { CommitSha } from "./CommitSha";
import { JOB_STATUS, PipelineDialog } from "./PipelineDialog";
import { StageBubble, StageMenu } from "./StageMenu";
import { useForge } from "../../store/forge";
import { useRunActions } from "./useRunActions";

interface PipelinesTabProps {
  rootId: string;
  /** The pull request's number. */
  number: number;
  /** False when the forge is not connected: then only the last commit's is known. */
  connected: boolean;
  runs: Remote<PipelineRun[]>;
  /** Reads them again, and the mark of the pull request in the overview. */
  onChanged: () => Promise<void>;
}

/** The stage whose jobs show, by where it is: running them again gives them new ids. */
interface OpenStage {
  sha: string;
  group: string;
  index: number;
  anchor: MenuAnchor;
}

/** What ran for each commit of a pull request, newest first. One opens in a dialog above this one. */
export function PipelinesTab({ rootId, number, connected, runs, onChanged }: PipelinesTabProps) {
  const { data, error, loading, reload } = runs;
  const [openSha, setOpenSha] = useState<string | null>(null);
  const opened = data?.find((run) => run.sha === openSha);
  /** The commit whose changes show. */
  const [diffSha, setDiffSha] = useState<string | null>(null);
  const diffed = data?.find((run) => run.sha === diffSha);
  const [stage, setStage] = useState<OpenStage | null>(null);
  const actions = useRunActions(rootId, number, onChanged);
  const forge = useForge(rootId);
  // Closing one with a new function each time would set its listeners again on every render.
  const closeStage = useCallback(() => setStage(null), []);
  const rows = data?.map((run) => ({ ...run, groups: run.groups.map(actions.shown) })) ?? [];
  const stageRun = stage && rows.find((run) => run.sha === stage.sha);
  const stageGroup = stageRun?.groups.find((group) => group.id === stage?.group);

  return (
    <>
      {error && (
        <div className="pull-note">
          <span className="field-error" role="alert">
            {error.message}
          </span>
          <Button className="btn btn-sm" busy={loading} onClick={() => void reload()}>
            Retry
          </Button>
        </div>
      )}
      {!data && !error && <PipelinesSkeleton />}
      {data?.length === 0 && <div className="pull-note text-3">No pipelines yet</div>}
      {rows.length > 0 && (
        <HoverList className="pull-card commit-list run-list fade-list">
          <Head />
          {rows.map((run) => (
            <Row
              key={run.sha}
              run={run}
              onOpen={() => setOpenSha(run.sha)}
              onCommit={() => setDiffSha(run.sha)}
              onStage={(group, index, anchor) => setStage({ sha: run.sha, group, index, anchor })}
            />
          ))}
        </HoverList>
      )}
      {stage && stageGroup && (
        <StageMenu group={stageGroup} index={stage.index} anchor={stage.anchor} actions={actions} onClose={closeStage} />
      )}
      {data && !connected && <div className="pull-notice text-2">Connect {forge.name} in Settings to see the earlier ones</div>}
      {opened && (
        <PipelineDialog
          key={opened.sha}
          rootId={rootId}
          number={number}
          run={opened}
          onChanged={onChanged}
          onClose={() => setOpenSha(null)}
        />
      )}
      {data && diffed && (
        <CommitDialog
          rootId={rootId}
          number={number}
          commits={data}
          commit={diffed}
          onPick={setDiffSha}
          onClose={() => setDiffSha(null)}
        />
      )}
    </>
  );
}

function Head() {
  return (
    <div className="run-head" aria-hidden>
      <span>Status</span>
      <span>Commit</span>
      <span>Stages</span>
    </div>
  );
}

interface RowProps {
  run: PipelineRun;
  onOpen: () => void;
  /** Shows what the commit changed. */
  onCommit: () => void;
  onStage: (group: string, index: number, anchor: MenuAnchor) => void;
}

/** The whole row opens the run, but for its commit, which shows its changes, and its stages, their jobs. */
function Row({ run, onOpen, onCommit, onStage }: RowProps) {
  const { sha, title, author, avatar, createdAt, latest, groups } = run;
  const jobs = jobsOf(groups);
  const { label, ...mark } = JOB_STATUS[overall(jobs)];
  const duration = workTime(jobs);
  return (
    <div className="run-row hover-item">
      <button type="button" className="run-open" aria-label={`Open the pipeline of ${shortSha(sha)}`} onClick={onOpen} />
      <div className="run-state">
        <span className={`status-chip is-${mark.tone}`}>
          <StatusMark {...mark} />
          {label}
        </span>
        {duration !== null && (
          <span className="run-fact">
            <Timer size={13} />
            {formatDuration(duration)}
          </span>
        )}
        {createdAt && (
          <span className="run-fact">
            <Calendar size={13} />
            <time dateTime={createdAt}>{timeAgo(createdAt)}</time>
          </span>
        )}
      </div>
      <div className="run-about">
        <button type="button" className="run-commit" title={title} onClick={onCommit}>
          <span className="truncate">{title}</span>
        </button>
        <span className="run-fact">
          <CommitSha sha={sha} />
          <Avatar name={author} url={avatar} />
          <span className="truncate">{author}</span>
        </span>
        <span className="run-tags">
          {latest && <span className="badge is-outline">Latest</span>}
          {groups.map((group) => (
            <span key={group.id} className="badge truncate">
              {groupLabel(group)}
            </span>
          ))}
        </span>
      </div>
      <div className="run-stages">
        {groups.flatMap((group) =>
          group.stages.map((stage, i) => (
            <StageBubble key={`${group.id}:${i}`} group={group} stage={stage} onOpen={(anchor) => onStage(group.id, i, anchor)} />
          )),
        )}
      </div>
    </div>
  );
}

function PipelinesSkeleton() {
  return (
    <Loading label="Loading pipelines" className="pull-card commit-list run-list fade-list">
      <Head />
      {[240, 190, 270].map((width) => (
        <div key={width} className="run-row">
          <span className="run-state">
            <Skeleton width={84} height={26} round />
            <span className="run-fact">
              <Skeleton width={64} />
            </span>
            <span className="run-fact">
              <Skeleton width={92} />
            </span>
          </span>
          <span className="run-about">
            <span className="skeleton-line">
              <Skeleton width={width} />
            </span>
            <span className="run-fact">
              <Skeleton width={60} />
              <Skeleton width={18} height={18} round />
              <Skeleton width={70} />
            </span>
            <span className="run-tags">
              <Skeleton width={56} height={18} round />
            </span>
          </span>
          <span className="run-stages">
            <Skeleton width={24} height={24} round />
            <Skeleton width={24} height={24} round />
            <Skeleton width={24} height={24} round />
          </span>
        </div>
      ))}
    </Loading>
  );
}
