import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpFromLine, FileText, GitCommitHorizontal } from "lucide-react";
import { splitPath } from "../../lib/path";
import type { FileDiff, Message } from "../../lib/types";
import { useGit, useGitProject } from "../../store/git";
import { useUi } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { Button } from "../ui/Button";
import { Collapse } from "../ui/Collapse";
import { HoverList } from "../ui/HoverList";
import { RollingNumber } from "../ui/RollingNumber";

const VISIBLE_ROWS = 3;
const SUBJECT_MAX = 72;

/** The commit message: the first line of the thread's last prompt, capitalized and capped. */
function commitMessage(messages: Message[]): string {
  const prompt = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
  const line = prompt.split("\n").find((l) => l.trim())?.trim() ?? "";
  const subject = [...line].slice(0, SUBJECT_MAX).join("").trim();
  return subject ? subject[0]!.toUpperCase() + subject.slice(1) : "Update";
}

/**
 * Under the last reply: the files changed and not committed, with Commit and Push
 * right there. They need a repository, a branch and something to save; `footer`, the
 * reply's Copy and time, always shows, at the end of the buttons' row when there is one.
 */
export function TurnActions({ messages, footer = null }: { messages: Message[]; footer?: ReactNode }) {
  const root = useActiveRoot();
  const rootId = root?.id ?? null;
  const git = useGitProject(rootId);
  const refresh = useGit((s) => s.refresh);
  const commit = useGit((s) => s.commit);
  const push = useGit((s) => s.push);
  const [busy, setBusy] = useState<"commit" | "push" | null>(null);

  // The turn that just ended may have edited files.
  useEffect(() => {
    if (rootId) void refresh(rootId);
  }, [rootId, refresh]);

  const branch = git.overview?.branch ?? null;
  const ahead = git.overview?.ahead ?? 0;
  if (!rootId || !branch || git.error || (git.working.length === 0 && ahead === 0)) return footer;

  const run = async (kind: "commit" | "push") => {
    setBusy(kind);
    try {
      if (kind === "commit") await commit(rootId, branch, commitMessage(messages));
      else await push(rootId, branch);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="turn-actions">
      {git.working.length > 0 && <ChangesCard rootId={rootId} files={git.working} />}
      <div className="turn-buttons">
        {git.working.length > 0 && (
          <Button
            className="chip-btn"
            icon={<GitCommitHorizontal size={14} />}
            busy={busy === "commit"}
            disabled={busy !== null}
            onClick={() => void run("commit")}
          >
            Commit
          </Button>
        )}
        {ahead > 0 && (
          <Button
            className="chip-btn"
            icon={<ArrowUpFromLine size={14} />}
            busy={busy === "push"}
            disabled={busy !== null}
            onClick={() => void run("push")}
          >
            Push
          </Button>
        )}
        {footer}
      </div>
    </div>
  );
}

function ChangesCard({ rootId, files }: { rootId: string; files: FileDiff[] }) {
  const [all, setAll] = useState(false);
  const openDiff = useUi((s) => s.openDiff);
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  const more = files.length - VISIBLE_ROWS;

  const row = (file: FileDiff) => {
    const { name, dir } = splitPath(file.path);
    return (
      <button
        key={file.path}
        type="button"
        className="changes-card-row hover-item"
        title={file.path}
        onClick={() => openDiff(rootId, file.path)}
      >
        <FileText size={15} className="text-2" />
        <span className="truncate">
          <span className="text-2">{dir}</span>
          {name}
        </span>
        <span className="stat" key={rootId}>
          <span className="add">
            +<RollingNumber value={file.additions} />
          </span>
          <span className="del">
            −<RollingNumber value={file.deletions} />
          </span>
        </span>
      </button>
    );
  };

  return (
    <section className="changes-card" aria-label="Changes">
      <header className="changes-card-head">
        <span>Changes</span>
        <span className="text-3">{files.length}</span>
        <div className="flex-1" />
        <span className="stat" key={rootId}>
          <span className="add">
            +<RollingNumber value={additions} />
          </span>
          <span className="del">
            −<RollingNumber value={deletions} />
          </span>
        </span>
      </header>
      <HoverList className={`changes-card-list${more > 0 ? " is-foldable" : ""}${all ? " is-open" : ""}`}>
        {files.slice(0, VISIBLE_ROWS).map(row)}
        {more > 0 && (
          <Collapse open={all}>
            <div className="list-section">{files.slice(VISIBLE_ROWS).map(row)}</div>
          </Collapse>
        )}
      </HoverList>
      {more > 0 && (
        <button type="button" className="expandable-toggle" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show less" : `Show ${more} more`}
        </button>
      )}
    </section>
  );
}
