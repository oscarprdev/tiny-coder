import { useCallback, useRef, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useLeave } from "../../lib/useLeave";

interface IslandPanelBoxProps {
  id: string;
  label: string;
  /** Its final size, set on it and not inherited, so one that leaves is not laid out again. */
  style: CSSProperties;
  box: RefObject<HTMLDivElement | null>;
  /** It asks something: the second click of a double click presses none of its buttons. */
  asks: boolean;
  children: ReactNode;
}

/** The island's content. It stays to fade while the shell shrinks. */
export function IslandPanelBox({ id, label, style, box, asks, children }: IslandPanelBoxProps) {
  const own = useRef<HTMLDivElement | null>(null);
  useLeave(own);
  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      own.current = el;
      box.current = el;
    },
    [box],
  );
  // The first click may have put this button under the pointer: the user has not read what it does.
  const guard = (e: MouseEvent) => {
    const button = (e.target as Element).closest("button");
    // Toolbars, chips and menus are pressed again on purpose.
    if (e.detail < 2 || !button || button.closest(".md-editor, .pull-fields, .menu")) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div ref={attach} id={id} className="island-panel" role="dialog" aria-label={label} style={style} onClickCapture={asks ? guard : undefined}>
      {children}
    </div>
  );
}
