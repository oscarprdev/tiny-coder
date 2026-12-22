import { memo, useMemo, useState, type ReactNode } from "react";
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
import { splitPath } from "../../lib/path";
import {
  agentBlocks,
  formatClock,
  formatCount,
  formatDuration,
  sameNode,
  summarizeSteps,
  type StepNode,
  type TurnItem,
  type WorkBlock,
} from "../../lib/turns";
import type { StepKind, ToolStep } from "../../lib/types";
import { Collapse } from "../ui/Collapse";
import { Spinner } from "../ui/Spinner";
import { CopyButton } from "./CopyButton";
import { Elapsed } from "./Elapsed";
import { Markdown } from "./Markdown";
import { TaskList } from "./TaskList";

/** Shorter steps show no time: it would only be noise. */
const SLOW_MS = 2000;

/**
 * One finished turn of the agent: its work folded under "Worked for 57s", its answer and when it
 * finished. The turn that is still running is `LiveTurn`.
 */
export const Turn = memo(function Turn({ item, after }: { item: TurnItem; after?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { blocks, tasks } = item.work;
  return (
    <div className="turn">
      {(blocks.length > 0 || tasks.length > 0) && (
        <div className="work-log">
          <button type="button" className="fold-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span>{item.durationMs != null ? `Worked for ${formatDuration(item.durationMs)}` : "Worked"}</span>
            <ChevronRight size={14} className="fold-chevron" />
          </button>
          <Collapse open={open}>
            <div className="work-blocks">
              {blocks.length > 0 && <WorkBlocks blocks={blocks} live={false} />}
              {tasks.length > 0 && <TaskList tasks={tasks} live={false} />}
            </div>
          </Collapse>
        </div>
      )}
      {item.final && (
        <div className="message message-assistant">
          <Markdown text={item.final.text} />
        </div>
      )}
      {item.notes.map((note) => (
        <div key={note.id} className="message message-activity">
          {note.text}
        </div>
      ))}
      {after}
      {item.final && <TurnFooter text={item.final.text} time={item.endedAt} />}
    </div>
  );
});

/** The steps and texts of a turn, in order. `live`: the turn is running, so its steps may be too. */
export const WorkBlocks = memo(function WorkBlocks({ blocks, live }: { blocks: WorkBlock[]; live: boolean }) {
  return (
    <div className="work-blocks">
      {blocks.map((block, i) =>
        block.kind === "text" ? (
          <div key={block.id} className="message message-assistant">
            <Markdown text={block.text} />
          </div>
        ) : (
          <StepGroup key={block.id} steps={block.steps} live={live} last={i === blocks.length - 1} />
        ),
      )}
    </div>
  );
});

/**
 * A run of steps with its title ("Read 4 files and ran a command"). While the turn runs, a group
 * folds once the agent has moved on and nothing in it is running; the user's own click wins.
 */
function StepGroup({ steps, live, last }: { steps: StepNode[]; live: boolean; last: boolean }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (!live || last || steps.some((n) => n.step.output == null));
  return (
    <div className="step-group">
      <button type="button" className="fold-head" aria-expanded={open} onClick={() => setChosen(!open)}>
        <span>{summarizeSteps(steps)}</span>
        <ChevronRight size={14} className="fold-chevron" />
      </button>
      <Collapse open={open}>
        <StepList steps={steps} live={live} />
      </Collapse>
    </div>
  );
}

function StepList({ steps, live }: { steps: StepNode[]; live: boolean }) {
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

/** "mcp__github__create_issue" as "Create issue". */
function toolTitle(name: string): string {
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
      return { verb: "Run Command", target: step.target };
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
export function agentNow({ children }: StepNode): string {
  const last = children[children.length - 1]?.step;
  if (!last || last.text) return "Thinking";
  const { verb, target } = rowText(last);
  return `${verb} ${target}`;
}

function pathLabel(path: string): string {
  const { dir, name } = splitPath(path);
  return `${dir}${name}`;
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
    const { step } = node;
    const Icon = ICONS[step.kind];
    const { verb, target } = rowText(step);
    const expandable = hasDetails(node);
    const unfinished = step.output == null;
    const running = live && unfinished;
    const content = (
      <>
        <span className="step-icon">{running ? <Spinner size={14} /> : <Icon size={16} />}</span>
        <span className="step-verb">{verb}</span>
        {target && <span className="step-target">{target}</span>}
        {step.isError && <span className="step-failed">Failed</span>}
        {unfinished && !running && <span className="step-meta">Not finished</span>}
        <StepMeta node={node} running={running} />
        {expandable && <ChevronRight size={14} className="fold-chevron" />}
      </>
    );
    return (
      <div className={`step-row${step.isError ? " is-error" : ""}`}>
        {expandable ? (
          <button type="button" className="step-line is-button" aria-expanded={open} title={step.target || undefined} onClick={() => setOpen((v) => !v)}>
            {content}
          </button>
        ) : (
          <div className="step-line" title={step.target || undefined}>
            {content}
          </div>
        )}
        {/* What a running sub-agent is on, without having to open it. */}
        {running && step.kind === "agent" && !open && <div className="step-now">{agentNow(node)}</div>}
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

/** The muted end of a row: how much a sub-agent did and how long the step took, or is taking. */
export function StepMeta({ node: { step, startedAt }, running }: { node: StepNode; running: boolean }) {
  // A thought already says it in its verb.
  if (step.kind === "thought") return null;
  const parts: string[] = [];
  if (step.kind === "agent") {
    if (step.detail) parts.push(step.detail);
    if (step.progress) {
      const { toolUses, tokens } = step.progress;
      parts.push(`${toolUses} ${toolUses === 1 ? "tool" : "tools"}`, `${formatCount(tokens)} tokens`);
    }
  }
  if (!running && step.durationMs != null && step.durationMs >= SLOW_MS) parts.push(formatDuration(step.durationMs));
  if (parts.length === 0 && !running) return null;
  return (
    <span className="step-meta">
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
      {running && <Elapsed since={startedAt} after={SLOW_MS} />}
    </span>
  );
}

/** A sub-agent's own thread: what it was asked, what it did and its report. */
export function AgentThread({ node, live }: StepRowProps) {
  const { step } = node;
  const blocks = useMemo(() => agentBlocks(node), [node]);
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
          <Markdown text={step.output} />
        </div>
      )}
    </>
  );
}

function StepDetails({ node, live }: StepRowProps) {
  const { step } = node;
  if (step.kind === "run") {
    return (
      <div className="step-details">
        <div className="step-card">
          {step.detail && <div className="step-about">{step.detail}</div>}
          <div className="step-command">
            <span className="step-prompt">$</span>
            <span>{step.target}</span>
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
function StepDiff({ oldText, newText }: { oldText: string; newText: string }) {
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

/** Under a finished answer: copy it, and when the turn ended. */
function TurnFooter({ text, time }: { text: string; time: number }) {
  return (
    <div className="turn-footer">
      <CopyButton text={text} label="Copy reply" />
      <span>{formatClock(time)}</span>
    </div>
  );
}
