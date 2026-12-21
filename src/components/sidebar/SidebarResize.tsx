import { useRef } from "react";
import { SIDEBAR_DEFAULT, useUi } from "../../store/ui";

/** The sidebar's right edge: drag to resize it, double-click to get the default width back. */
export function SidebarResize() {
  const setSidebarWidth = useUi((s) => s.setSidebarWidth);
  const dragging = useRef(false);

  return (
    <div
      className="sidebar-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(e) => {
        if (!dragging.current) return;
        // The slot starts at the window's left edge and the sidebar sits `--sidebar-inset` inside it.
        const inset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-inset")) || 0;
        const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
        setSidebarWidth(e.clientX - left - inset);
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("is-resizing");
      }}
    />
  );
}
