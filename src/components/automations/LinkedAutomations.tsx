// The automations that run after one: folded away on its card and its rows, open in its dialog.
import { useState, type ReactNode } from "react";
import { ChevronRight, Link2 } from "lucide-react";
import { stepsProgress, type StepProgress } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { Collapse } from "../ui/Collapse";
import { StatusMark } from "../ui/StatusMark";
import { useTooltip } from "../ui/Tooltip";
import { RUNS, runTook } from "./parts";
import { Step, StepLine, StepNumber } from "./StepLine";

interface Linked {
  /** Says that there are some and how many, and shows them. */
  toggle: ReactNode;
  /** One under another, in the order they run. Its rows need a `HoverList` around. */
  list: ReactNode;
}

/** Null for one that nothing runs after, or for none. */
export function useLinkedAutomations(automation: Automation | null): Linked | null {
  const all = useAutomations((s) => s.list) ?? [];
  const [open, setOpen] = useState(false);
  const steps = automation ? stepsProgress(automation, all) : [];
  if (steps.length === 0) return null;
  return {
    toggle: <Toggle count={steps.length} open={open} onToggle={() => setOpen((v) => !v)} />,
    list: (
      <Collapse open={open}>
        <LinkedList steps={steps} />
      </Collapse>
    ),
  };
}

function Toggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  const label = count === 1 ? "1 linked automation" : `${count} linked automations`;
  const { handlers, tooltip } = useTooltip(label);
  return (
    <>
      <button type="button" className="linked-toggle" aria-label={label} aria-expanded={open} onClick={onToggle} {...handlers}>
        <Link2 size={12} />
        {count}
        <ChevronRight size={12} className="fold-chevron" />
      </button>
      {tooltip}
    </>
  );
}

/** The linked ones, one under another, numbered in the order they run. It needs a `HoverList` around. */
export function LinkedList({ steps }: { steps: StepProgress[] }) {
  return (
    <div
      className="linked-list"
      // On a card, the menu of a right-click would be that of the one they follow.
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <StepLine label="Linked automations">
        {steps.map((step, i) => (
          <Step key={step.automation.id}>
            <StepNumber n={i + 1} />
            <LinkedAutomation step={step} />
          </Step>
        ))}
      </StepLine>
    </div>
  );
}

/** One of them, with how it went the last time, if it was reached. It opens its dialog. */
function LinkedAutomation({ step: { automation, state, run } }: { step: StepProgress }) {
  const openDialog = useAutomations((s) => s.openDialog);
  const isRunning = state === "running";
  return (
    <button type="button" className="linked-item hover-item" aria-haspopup="dialog" onClick={() => openDialog(automation.id)}>
      <span className="truncate">{automation.name}</span>
      {state ? (
        <span className="linked-went">
          <StatusMark {...RUNS[state]} label={isRunning ? undefined : RUNS[state].label} size={14} />
          {isRunning ? "Running" : run && runTook(run)}
        </span>
      ) : (
        <span className="sr-only">, not reached</span>
      )}
    </button>
  );
}
