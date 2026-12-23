import { useEffect, useRef, useState } from "react";
import { useEscape } from "../../lib/useEscape";
import { useAutomations } from "../../store/automations";
import { AutomationDetail } from "./AutomationDetail";
import { AutomationForm } from "./AutomationForm";

/** The pane beside the list, with an automation's detail or its form. It slides and stays mounted. */
export function AutomationPane({ now }: { now: number }) {
  const open = useAutomations((s) => s.open);
  const close = useAutomations((s) => s.close);
  useEscape(close, open !== null);
  // What was open last stays while the pane slides shut.
  const [shown, setShown] = useState(open);
  if (open && open !== shown) setShown(open);

  // Closing leaves the focus nowhere: it goes back to the row the pane was about.
  const about = useRef<string | null>(null);
  useEffect(() => {
    if (open) {
      about.current = open.id;
      return;
    }
    const lost = document.activeElement === document.body || document.activeElement?.closest(".automation-pane");
    if (about.current && lost) {
      document.querySelector<HTMLElement>(`[data-automation="${about.current}"] .automation-open`)?.focus();
    }
    about.current = null;
  }, [open]);

  return (
    <div className={`automation-pane-slot${open ? " is-open" : ""}`} inert={!open}>
      <aside className="automation-pane" aria-label="Automation">
        {shown?.kind === "detail" && <AutomationDetail key={shown.id} id={shown.id} now={now} />}
        {shown?.kind === "form" && <AutomationForm key={shown.id ?? "new"} id={shown.id} />}
      </aside>
    </div>
  );
}
