import { useCallback, useState } from "react";
import { gitPullRequestCommits } from "../../lib/commands";
import { timeAgo } from "../../lib/links";
import type { PullCommit } from "../../lib/types";
import { useRemote } from "../../lib/useRemote";
import { CopyButton } from "../chat/CopyButton";
import { useForge } from "../../store/forge";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { HoverList } from "../ui/HoverList";
import { Loading, Skeleton } from "../ui/Skeleton";
import { CommitDialog, shortSha } from "./CommitDialog";

/** The commits of each day, in the order they came. */
function byDay(commits: PullCommit[]): { day: string; commits: PullCommit[] }[] {
  const days: { day: string; commits: PullCommit[] }[] = [];
  for (const commit of commits) {
    const day = new Date(commit.committedAt).toLocaleDateString(undefined, { dateStyle: "long" });
    const last = days[days.length - 1];
    if (last?.day === day) last.commits.push(commit);
    else days.push({ day, commits: [commit] });
  }
  return days;
}

interface CommitsTabProps {
  rootId: string;
  number: number;
  /** How many it has, once known: GitHub lists only the first 250. */
  total: number | null;
  /** A new value reads them again. */
  refreshSeq: number;
}

/** The commits of a pull request, oldest first. One opens what it changed in a dialog above this one. */
export function CommitsTab({ rootId, number, total, refreshSeq }: CommitsTabProps) {
  const forge = useForge(rootId);
  const read = useCallback(() => gitPullRequestCommits(rootId, number), [rootId, number, refreshSeq]);
  const { data, error, loading, reload } = useRemote(read);
  const [openSha, setOpenSha] = useState<string | null>(null);
  const opened = data?.find((commit) => commit.sha === openSha);

  return (
    <div className="pull-commits fade-list">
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
      {!data && !error && <CommitsSkeleton />}
      {data?.length === 0 && <span className="text-3">No commits</span>}
      {data &&
        byDay(data).map(({ day, commits }) => (
          <section key={commits[0]!.sha} className="commit-day" aria-label={day}>
            <header className="text-2">{day}</header>
            <HoverList className="pull-card commit-list fade-list">
              {commits.map((commit) => (
                <div key={commit.sha} className="commit-row hover-item">
                  <button type="button" className="commit-main" title={commit.title} onClick={() => setOpenSha(commit.sha)}>
                    <b className="truncate">{commit.title}</b>
                    <span className="commit-by text-2">
                      <Avatar name={commit.author} url={commit.avatar} />
                      <span className="truncate">
                        {commit.author} committed{" "}
                        <time dateTime={commit.committedAt} title={new Date(commit.committedAt).toLocaleString()}>
                          {timeAgo(commit.committedAt)}
                        </time>
                      </span>
                    </span>
                  </button>
                  <code className="text-2">{shortSha(commit.sha)}</code>
                  <CopyButton text={commit.sha} label="Copy commit SHA" />
                </div>
              ))}
            </HoverList>
          </section>
        ))}
      {data && total !== null && data.length >= 250 && total > data.length && (
        <div className="pull-notice">
          {forge.name} lists the first {data.length} of its {total} commits
        </div>
      )}
      {data && opened && (
        <CommitDialog
          rootId={rootId}
          number={number}
          commits={data}
          commit={opened}
          onPick={setOpenSha}
          onClose={() => setOpenSha(null)}
        />
      )}
    </div>
  );
}

function CommitsSkeleton() {
  return (
    <Loading label="Loading commits" className="commit-day">
      <header>
        <Skeleton width={120} />
      </header>
      <div className="pull-card commit-list fade-list">
        {[230, 180, 270].map((width) => (
          <div key={width} className="commit-row">
            <div className="commit-main">
              <span className="skeleton-line">
                <Skeleton width={width} />
              </span>
              <span className="commit-by">
                <Skeleton width={18} height={18} round />
                <Skeleton width={150} />
              </span>
            </div>
            <Skeleton width={54} />
          </div>
        ))}
      </div>
    </Loading>
  );
}
