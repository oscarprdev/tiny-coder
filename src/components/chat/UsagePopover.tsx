import { useEffect, useRef } from "react";
import { useFitAbove } from "../../lib/useFitAbove";
import { useLeave } from "../../lib/useLeave";
import { planLabel } from "../../store/ai";
import { usePlanUsage } from "../../store/planUsage";
import { useUi } from "../../store/ui";
import { PlanView } from "../usage/PlanView";

/** `/usage`: the plan's limits above the composer. The composer's field keeps focus. */
export function UsagePopover({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const plan = usePlanUsage((s) => planLabel(s.usage?.plan ?? null));
  const openCurrentUsage = useUi((s) => s.openCurrentUsage);
  /** Another surface is over the chat. */
  const covered = useUi((s) => s.settings !== null || s.searchOpen);

  useEffect(() => {
    if (covered) onClose();
  }, [covered, onClose]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    // Captured on the window, so this Esc does nothing else.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  useFitAbove(ref);
  useLeave(ref);

  return (
    // Clicks must not move focus out of the composer's field.
    <div
      ref={ref}
      className="skill-popover chat-menu usage-popover"
      role="dialog"
      aria-label="Plan usage"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="usage-popover-head">
        <span className="truncate">{plan ? `${plan} plan` : "Usage"}</span>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose();
            // Or Enter would send the draft from behind Settings.
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            openCurrentUsage();
          }}
        >
          Details
        </button>
      </div>
      <PlanView compact />
    </div>
  );
}
