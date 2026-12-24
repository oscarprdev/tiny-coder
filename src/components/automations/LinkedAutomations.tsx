// The automations that run after one, folded away on its card and on its rows.
import { useState, type ReactNode } from "react";
import { ChevronRight, CornerDownRight, Link2 } from "lucide-react";
import { stepsProgress, type StepProgress } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { Collapse } from "../ui/Collapse";
import { StatusMark } from "../ui/StatusMark";
import { useTooltip } from "../ui/Tooltip";
import { RUNS, runTook } from "./parts";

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
        {/* On a card, the menu of a right-click would be that of the one they follow. */}
        <ol
          className="linked-list list-section"
          aria-label="Linked automations"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {steps.map((step) => (
            <LinkedAutomation key={step.automation.id} step={step} />
          ))}
        </ol>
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

/** One of them, with how it went the last time, if it was reached. It opens its dialog. */
function LinkedAutomation({ step: { automation, state, run } }: { step: StepProgress }) {
  const openDialog = useAutomations((s) => s.openDialog);
  return (
    <li>
      <button type="button" className="linked-item hover-item" aria-haspopup="dialog" onClick={() => openDialog(automation.id)}>
        {state ? <StatusMark {...RUNS[state]} size={14} /> : <CornerDownRight size={14} className="text-3" />}
        <span className="truncate">{automation.name}</span>
        {!state && <span className="sr-only">, not reached</span>}
        <span className="linked-took">{state === "running" ? "Running" : run && runTook(run)}</span>
      </button>
    </li>
  );
}
