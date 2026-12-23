import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, MessageSquare, X } from "lucide-react";
import { runFolder } from "../../lib/automations";
import * as api from "../../lib/commands";
import { FORGES } from "../../lib/forge";
import { splitPath } from "../../lib/path";
import { pullLabel, pullLinks, runActions, runRoot, runTurn, type ChangedFile, type RunTurn } from "../../lib/runReport";
import { formatWhen } from "../../lib/schedule";
import { groupTurns } from "../../lib/turns";
import type { Automation, AutomationRun } from "../../lib/types";
import { useRemote } from "../../lib/useRemote";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { ExpandableText } from "../chat/ExpandableText";
import { NoFileLinks } from "../chat/InlineCode";
import { Link } from "../chat/Link";
import { Markdown } from "../chat/Markdown";
import { StepDiff, StepList } from "../chat/Steps";
import { Collapse } from "../ui/Collapse";
import { FadeScroll } from "../ui/FadeScroll";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { Sheet } from "../ui/Sheet";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { StatusMark } from "../ui/StatusMark";
import { ProjectChip } from "./ProjectChip";
import { useOpenThread } from "./RowActions";
import { RUNS, runTook } from "./RunHistory";

/** A finished run, to read: what it was asked, what it answered and what it did. */
export function RunReport() {
  const report = useAutomations((s) => s.report);
  const automation = useAutomations((s) => s.list?.find((a) => a.id === s.report?.automationId));
  const close = useAutomations((s) => s.closeReport);
  if (!report || !automation) return null;
  return (
    <Sheet key={report.run.id} label={`${automation.name} run`} under="nothing" onClose={close}>
      {(fade) => <Content automation={automation} run={report.run} close={fade} />}
    </Sheet>
  );
}

function Content({ automation, run, close }: { automation: Automation; run: AutomationRun; close: () => void }) {
  const { status, trigger, startedAt, threadId } = run;
  const exists = useWorkspace((s) => s.threads.some((t) => t.id === threadId));
  const loaded = useWorkspace((s) => s.loaded);
  // At once: the thread takes the window, and nothing of the report should lie over it.
  const closeNow = useAutomations((s) => s.close);
  const openThread = useOpenThread();
  const took = runTook(run);

  const body = () => {
    if (!loaded) return <ReportSkeleton />;
    if (!threadId) return <Missing automation={automation} run={run} why="It has no thread." />;
    if (!exists) return <Missing automation={automation} run={run} why="Its thread was deleted." />;
    return <FromThread automation={automation} run={run} threadId={threadId} />;
  };

  return (
    <>
      <header className="run-report-head">
        <div className="run-report-title">
          <h2 className="truncate">{automation.name}</h2>
          {threadId && exists && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                closeNow();
                openThread(threadId);
              }}
            >
              <MessageSquare size={13} />
              Open thread
            </button>
          )}
          <IconButton label="Close" shortcut="Esc" onClick={close}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="run-report-meta">
          <StatusMark {...RUNS[status]} label={undefined} />
          <span className="run-report-status">{RUNS[status].label}</span>
          <span>{formatWhen(startedAt, automation.timezone)}</span>
          {took && <span>{took}</span>}
          {trigger === "manual" && <span>Manual</span>}
          <ProjectChip folders={[runFolder(automation, run)]} />
        </div>
      </header>
      <FadeScroll className="automation-dialog-body run-report-body" padding={20} top={0}>
        <NoFileLinks value={true}>{body()}</NoFileLinks>
      </FadeScroll>
    </>
  );
}

interface FromProps {
  automation: Automation;
  run: AutomationRun;
}

function FromThread({ automation, run, threadId }: FromProps & { threadId: string }) {
  const read = useCallback(() => api.getThreadMessages(threadId), [threadId]);
  const { data, error, reload } = useRemote(read);
  const turn = useMemo(() => data && runTurn(data, run), [data, run]);
  if (!data) return error ? <ReadError message={error.message} onRetry={() => void reload()} /> : <ReportSkeleton />;
  if (!turn) return <Missing automation={automation} run={run} why="Nothing of this run is in its thread." />;
  return <Report turn={turn} run={run} automation={automation} />;
}

/** What the run keeps of itself, when its turn can't be read. */
function Missing({ automation, run, why }: FromProps & { why: string }) {
  return (
    <>
      <p className="text-3">{why}</p>
      <Section title="Prompt, as saved now">
        <Prompt text={automation.prompt} />
      </Section>
      {run.detail && (
        <Section title="Result">
          <p className="run-report-text message">{run.detail}</p>
        </Section>
      )}
    </>
  );
}

function Report({ turn, run, automation }: FromProps & { turn: RunTurn }) {
  const folder = runFolder(automation, run);
  const rootPath = useWorkspace((s) =>
    runRoot(s.threads.find((t) => t.id === run.threadId)?.worktreeId ?? null, folder, s.projects, s.worktrees),
  );
  const answer = useMemo(() => groupTurns(turn.reply).find((item) => item.kind === "turn"), [turn]);
  const { files, commands } = useMemo(() => runActions(turn.reply, rootPath), [turn, rootPath]);
  const links = useMemo(() => pullLinks(turn.reply), [turn]);
  const forge = links.every((url) => url.includes("/-/merge_requests/")) ? FORGES.gitlab : FORGES.github;

  return (
    <>
      <Section title="Prompt">
        <Prompt text={turn.prompt.text} />
      </Section>
      <Section title="Answer">
        {answer?.final && (
          <div className="message message-assistant">
            <Markdown text={answer.final.text} />
          </div>
        )}
        {/* What the run kept says why there is nothing: Tiny Coder quitting, say. */}
        {!answer?.final && !answer?.notes.length && <p className="text-3">{run.detail ?? "No answer"}</p>}
        {answer?.notes.map((note) => (
          <div key={note.id} className="message message-activity">
            {note.text}
          </div>
        ))}
      </Section>
      {links.length > 0 && (
        <Section title={`${forge.title}s`}>
          <ul className="run-report-links">
            {links.map((url) => (
              <li key={url}>
                <Link href={url}>{pullLabel(url)}</Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Changes">
        {files.length === 0 ? (
          <p className="text-3">No file edits</p>
        ) : (
          <div className="run-report-files list-section">
            {files.map((file) => (
              <File key={file.path} file={file} />
            ))}
          </div>
        )}
      </Section>
      {commands.length > 0 && (
        <Section title="Commands">
          <StepList steps={commands} live={false} />
        </Section>
      )}
    </>
  );
}

/** A file the run changed, which opens on its diffs. Some providers only tell its name. */
function File({ file: { path, edits, deleted } }: { file: ChangedFile }) {
  const [open, setOpen] = useState(false);
  const diffs = edits.filter((step) => step.oldText || step.newText);
  const { dir, name } = splitPath(path);
  const head = (
    <>
      <FileTypeIcon name={path} size={14} />
      <span className="truncate">
        <span className="text-3">{dir}</span>
        {name}
      </span>
      {deleted && <span className="run-report-deleted del">Deleted</span>}
    </>
  );
  if (diffs.length === 0) {
    return (
      <div className="run-report-file" title={path}>
        {head}
      </div>
    );
  }
  return (
    <div>
      <button type="button" className="run-report-file" title={path} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {head}
        <ChevronRight size={14} className="fold-chevron" />
      </button>
      <Collapse open={open}>
        <div className="run-report-diffs">
          {diffs.map((step) => (
            <StepDiff key={step.id} oldText={step.oldText ?? ""} newText={step.newText ?? ""} />
          ))}
        </div>
      </Collapse>
    </div>
  );
}

function Prompt({ text }: { text: string }) {
  return (
    <div className="run-report-prompt message">
      <ExpandableText text={text} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="run-report-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function ReportSkeleton() {
  return (
    <Loading label="Loading run">
      {["Prompt", "Answer", "Changes"].map((title) => (
        <Section key={title} title={title}>
          <div>
            <SkeletonText widths={["82%", "64%"]} />
          </div>
        </Section>
      ))}
    </Loading>
  );
}
