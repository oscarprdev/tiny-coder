import { memo, useContext, useId, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  ChevronRight,
  FileText,
  Globe,
  Lightbulb,
  Pencil,
  Search,
  SquareTerminal,
  Wrench,
  X,
} from "lucide-react";
import { serverToolTitle } from "../../lib/mcp";
import { relativePath, splitPath } from "../../lib/path";
import { questionsAsMarkdown, withoutOpenQuestion, withoutQuestions } from "../../lib/questions";
import { blinkBlock } from "../../lib/selectionPainter";
import {
  agentBlocks,
  formatCount,
  formatDuration,
  saidLine,
  sameNode,
  summarizeSteps,
  type StepNode,
  type WorkBlock,
} from "../../lib/turns";
import type { StepKind, ToolStep } from "../../lib/types";
import { useUi } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { Collapse } from "../ui/Collapse";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { Spinner } from "../ui/Spinner";
import { CopyButton } from "./CopyButton";
import { Elapsed } from "./Elapsed";
import { Markdown } from "./Markdown";
import { RunPaused } from "./runPaused";

/** Shorter steps show no time: it would only be noise. */
const SLOW_MS = 2000;

/** The steps and texts of a turn, in order. `live`: the turn is running, so its steps may be too. */
export const WorkBlocks = memo(function WorkBlocks({ blocks, live }: { blocks: WorkBlock[]; live: boolean }) {
  return (
    <div className="work-blocks">
      {blocks.map((block) => {
        if (block.kind !== "text") return <StepGroup key={block.id} steps={block.steps} live={live} />;
        // While the turn runs, its questions wait for the island.
        const text = live ? withoutQuestions(block.text) : block.text;
        return (
          text && (
            <div key={block.id} className="message message-assistant">
              <Markdown text={text} />
            </div>
          )
        );
      })}
    </div>
  );
});

/**
 * A run of steps with its title ("Read 4 files and ran a command"). Closed until the user opens
 * it, also while the turn runs: the status line already says what is going on.
 */
function StepGroup({ steps, live }: { steps: StepNode[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="step-group">
      <button type="button" className="fold-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{summarizeSteps(steps)}</span>
        <ChevronRight size={14} className="fold-chevron" />
      </button>
      <Collapse open={open}>
        <StepList steps={steps} live={live} />
      </Collapse>
    </div>
  );
}

export function StepList({ steps, live }: { steps: StepNode[]; live: boolean }) {
  return (
    <div className="step-list">
      {steps.map((node) => (
        <StepRow key={node.step.id} node={node} live={live} />
      ))}
    </div>
  );
}

const ICONS: Record<StepKind, typeof FileText> = {
  read: FileText,
  edit: Pencil,
  write: Pencil,
  run: SquareTerminal,
  search: Search,
  web: Globe,
  agent: Bot,
  thought: Lightbulb,
  other: Wrench,
};

/** "mcp__github__create_issue" as "Create issue"; a server of the app's goes by its name too. */
function toolTitle(name: string): string {
  const ofServer = serverToolTitle(name);
  if (ofServer) return ofServer;
  const base = name.split("__").pop() ?? name;
  const words = base.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Tool";
}

/** The bold verb of a row and what it acted on. */
function rowText(step: ToolStep): { verb: string; target: string } {
  switch (step.kind) {
    case "read":
      return { verb: "Read", target: pathLabel(step.target) };
    case "edit":
      return { verb: "Edit", target: pathLabel(step.target) };
    case "write":
      return { verb: "Write", target: pathLabel(step.target) };
    case "run":
      // What the agent says it does; the command itself shows once the row is open.
      return { verb: "Run Command", target: step.detail || step.target.split("\n")[0]! };
    case "search":
      return { verb: "Search", target: step.detail ? `${step.target} in ${pathLabel(step.detail)}` : step.target };
    case "web":
      return { verb: step.name === "WebSearch" ? "Search Web" : "Fetch", target: step.target };
    case "agent":
      return { verb: "Agent", target: step.target };
    case "thought":
      return { verb: step.durationMs != null && step.durationMs >= 1000 ? `Thought for ${formatDuration(step.durationMs)}` : "Thought", target: "" };
    default:
      return { verb: toolTitle(step.name), target: step.target };
  }
}

/** What a running sub-agent is on. */
export function agentNow(node: StepNode): string {
  return agentDoing(node) ?? "Thinking";
}

/** The same, or null when there is nothing to tell. */
export function agentDoing({ children }: StepNode): string | null {
  const last = children[children.length - 1]?.step;
  if (!last) return null;
  if (last.text) return saidLine(last.text);
  if (last.kind === "run" && last.detail) return last.detail;
  const { verb, target } = rowText(last);
  return `${verb} ${target}`;
}

function pathLabel(path: string): string {
  const { dir, name } = splitPath(path);
  return `${dir}${name}`;
}

/** How a CLI says that what it was to read is no file: a folder, or nothing at all. */
const NOT_A_FILE = /EISDIR|does not exist|no such file|not found/i;

/** The file a row names apart, as a chip can't go inside the row's button. */
function stepFile({ kind, target, isError, output }: ToolStep): string | null {
  if (kind !== "edit" && kind !== "write" && kind !== "read") return null;
  if (kind === "read" && isError && NOT_A_FILE.test(output ?? "")) return null;
  return target || null;
}

/** What opens under a row, if anything. */
function hasDetails({ step, children }: StepNode): boolean {
  switch (step.kind) {
    case "thought":
      return false;
    case "run":
      return true;
    case "edit":
    case "write":
      return Boolean(step.oldText || step.newText);
    case "agent":
      return children.length > 0 || Boolean(step.prompt || step.output?.trim());
    default:
      return Boolean(step.output?.trim()) && (step.isError || step.kind !== "read");
  }
}

interface StepRowProps {
  node: StepNode;
  /** The turn (or the sub-agent) this step belongs to is still running. */
  live: boolean;
}

const StepRow = memo(
  function StepRow({ node, live }: StepRowProps) {
    const [open, setOpen] = useState(false);
    const id = useId();
    const { step } = node;
    const Icon = ICONS[step.kind];
    const { verb, target } = rowText(step);
    const expandable = hasDetails(node);
    const unfinished = step.output == null;
    const running = live && unfinished;
    const paused = useContext(RunPaused);
    const moving = running && !paused;
    const file = stepFile(step);
    const title = (step.kind === "run" ? target : step.target) || undefined;
    const head = (
      <>
        <span className="step-icon">{moving ? <Spinner size={14} /> : <Icon size={16} />}</span>
        <span className="step-verb">{verb}</span>
        {!file && target && <span className="step-target">{target}</span>}
      </>
    );
    const tail = (
      <>
        {step.isError && (
          <span id={`${id}-failed`} className="step-failed">
            Failed
          </span>
        )}
        {unfinished && !running && (
          <span id={`${id}-unfinished`} className="step-meta">
            Not finished
          </span>
        )}
        <StepMeta id={`${id}-meta`} node={node} running={moving} />
        {expandable && <ChevronRight size={14} className="fold-chevron" />}
      </>
    );
    return (
      <div className={`step-row${step.isError ? " is-error" : ""}`}>
        <div className={`step-line${expandable ? " is-button" : ""}`} title={title}>
          {expandable ? (
            // Its hit area covers the whole row (app.css).
            <button
              type="button"
              className="step-toggle"
              aria-expanded={open}
              aria-label={file ? `${verb} ${splitPath(file).name}` : undefined}
              // What the row says after it; an id with nothing to it is skipped.
              aria-describedby={`${id}-failed ${id}-unfinished ${id}-meta`}
              onClick={() => setOpen((v) => !v)}
            >
              {head}
            </button>
          ) : (
            head
          )}
          {file && <StepFile path={file} />}
          {tail}
        </div>
        {/* What a running sub-agent is on, without having to open it. */}
        {running && step.kind === "agent" && !open && <div className="step-now">{paused ? "Paused" : agentNow(node)}</div>}
        {expandable && (
          <Collapse open={open}>
            <StepDetails node={node} live={running} />
          </Collapse>
        )}
      </div>
    );
  },
  (a, b) => a.live === b.live && sameNode(a.node, b.node),
);

/** The file a step read or changed: a chip that opens it, when it is inside the active folder. */
function StepFile({ path }: { path: string }) {
  const root = useActiveRoot();
  const selectFile = useUi((s) => s.selectFile);
  const openPanel = useUi((s) => s.openPanel);
  const inside = root ? relativePath(path, root.path) : null;
  if (!root || !inside) return <span className="step-target">{pathLabel(path)}</span>;
  return (
    <button
      type="button"
      className="ref-chip step-file"
      title={inside}
      onClick={() => {
        selectFile(root.id, inside);
        openPanel("files");
      }}
    >
      <FileTypeIcon name={inside} size={12} />
      <span className="truncate">{splitPath(inside).name}</span>
    </button>
  );
}

interface StepMetaProps {
  node: StepNode;
  running: boolean;
  id?: string;
  /** Says a sub-agent's type; off where a badge already does. */
  type?: boolean;
}

/** The muted end of a row: how much a sub-agent did and how long the step took, or is taking. */
export function StepMeta({ node: { step, startedAt }, running, id, type = true }: StepMetaProps) {
  // A thought already says it in its verb.
  if (step.kind === "thought") return null;
  const parts: string[] = [];
  if (step.kind === "agent") {
    if (type && step.detail) parts.push(step.detail);
    if (step.progress) {
      const { toolUses, tokens } = step.progress;
      parts.push(`${toolUses} ${toolUses === 1 ? "tool" : "tools"}`);
      // A parallel run doesn't tell them.
      if (tokens > 0) parts.push(`${formatCount(tokens)} tokens`);
    }
  }
  if (!running && step.durationMs != null && step.durationMs >= SLOW_MS) parts.push(formatDuration(step.durationMs));
  if (parts.length === 0 && !running) return null;
  return (
    <span id={id} className="step-meta">
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
      {running && <Elapsed since={startedAt} after={SLOW_MS} />}
    </span>
  );
}

/** A sub-agent's text with its questions as titles and lists, never the block, cut short or not. */
const readable = (text: string) => withoutOpenQuestion(questionsAsMarkdown(text));

/** A sub-agent's own thread: what it was asked, what it did and its report. */
export function AgentThread({ node, live }: StepRowProps) {
  const { step } = node;
  const blocks = useMemo(
    () => agentBlocks(node).map((b) => (b.kind === "text" ? { ...b, text: readable(b.text) } : b)),
    [node],
  );
  return (
    <>
      {step.prompt && (
        <div className="message message-user">
          <div className="bubble">{step.prompt}</div>
        </div>
      )}
      {blocks.length > 0 && <WorkBlocks blocks={blocks} live={live} />}
      {step.output?.trim() && (
        <div className={`message message-assistant${step.isError ? " is-error" : ""}`}>
          <Markdown text={readable(step.output)} />
        </div>
      )}
    </>
  );
}

function StepDetails({ node, live }: StepRowProps) {
  const { step } = node;
  const card = useRef<HTMLDivElement>(null);
  if (step.kind === "run") {
    return (
      <div className="step-details">
        <div className="step-card" ref={card}>
          <div className="step-command-row">
            <div className="step-command">
              <span className="step-prompt">$</span>
              <span>{step.target}</span>
            </div>
            <CopyButton text={step.target} label="Copy command" className="step-copy" onCopied={() => blinkBlock(card.current)} />
          </div>
          {step.output != null && (
            <div className={`step-status${step.isError ? " is-error" : ""}`}>
              {step.isError ? <X size={12} /> : <Check size={12} />}
              {step.isError ? "Failure" : "Success"}
            </div>
          )}
        </div>
        {step.output?.trim() && <pre className="step-output">{step.output}</pre>}
      </div>
    );
  }
  if (step.kind === "edit" || step.kind === "write") {
    return (
      <div className="step-details">
        <StepDiff oldText={step.oldText ?? ""} newText={step.newText ?? ""} />
        {step.isError && step.output?.trim() && <pre className="step-output">{step.output}</pre>}
      </div>
    );
  }
  if (step.kind === "agent") {
    return (
      <div className="step-details agent-thread">
        <AgentThread node={node} live={live} />
      </div>
    );
  }
  return (
    <div className="step-details">
      <pre className="step-output">{step.output}</pre>
    </div>
  );
}

/** The removed lines, then the added ones. */
export function StepDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const removed = oldText ? oldText.split("\n") : [];
  const added = newText ? newText.split("\n") : [];
  return (
    <div className="step-diff" role="group" aria-label="Edit">
      {removed.map((line, i) => (
        <div key={`d${i}`} className="step-diff-line is-del">
          <span className="step-diff-sign">−</span>
          <span className="step-diff-text">{line || " "}</span>
        </div>
      ))}
      {added.map((line, i) => (
        <div key={`a${i}`} className="step-diff-line is-add">
          <span className="step-diff-sign">+</span>
          <span className="step-diff-text">{line || " "}</span>
        </div>
      ))}
    </div>
  );
}
