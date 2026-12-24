import { useEffect, type PointerEvent } from "react";
import { useTooltip } from "../ui/Tooltip";

/**
 * The tooltip beside a sidebar row, saying `label` (null for none). It stays away while `quiet`
 * (the row's menu or its rename), during a drag, and over the row's buttons, which have their own.
 * Spread `row` on the row and `actions` on the box of its buttons.
 */
export function useRowTooltip(label: string | null, quiet: boolean) {
  const { show, hide, tooltip } = useTooltip(label ?? "", undefined, { side: "right" });
  const off = quiet || label === null;

  // What was showing or about to must not come back once the menu is gone.
  useEffect(() => {
    if (off) hide();
  }, [off]);

  const enter = (row: HTMLElement) => {
    // `useReorder` marks the body during a drag, while other rows slide under the pointer.
    if (!off && !document.body.classList.contains("is-reordering")) show(row);
  };

  return {
    row: {
      onPointerEnter: (e: PointerEvent<HTMLElement>) => enter(e.currentTarget),
      onPointerLeave: hide,
      // Captured, so it leaves the row's own press (the start of a drag) alone.
      onPointerDownCapture: hide,
    },
    actions: {
      onPointerEnter: hide,
      onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        const row = e.currentTarget.closest<HTMLElement>(".sidebar-row");
        if (row) enter(row);
      },
    },
    tooltip: off ? null : tooltip,
  };
}
