import { useEffect, useLayoutEffect, useRef } from "react";
import { planLabel } from "../../store/ai";
import { usePlanUsage } from "../../store/planUsage";
import { useUi } from "../../store/ui";
import { PlanView } from "../usage/PlanView";

/** What stays free above the popover: the chat's topbar and the gaps around it. */
const TOP_ROOM = 60;
const MIN_HEIGHT = 120;

/** `/usage`: the plan's limits above the composer. The textarea keeps focus. */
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

  // As tall as the room above the composer, then it scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    const composer = el?.parentElement;
    if (!el || !composer) return;
    const fit = () => {
      el.style.maxHeight = `${Math.max(MIN_HEIGHT, composer.getBoundingClientRect().top - TOP_ROOM)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(composer);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);

  return (
    // Clicks must not move focus out of the textarea.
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
