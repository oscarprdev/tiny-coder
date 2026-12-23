import { useCallback, useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { readSkill } from "../../lib/commands";
import { useEscape } from "../../lib/useEscape";
import { useFitAbove } from "../../lib/useFitAbove";
import { useLeave } from "../../lib/useLeave";
import { useRemote } from "../../lib/useRemote";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { Markdown } from "./Markdown";

interface SkillPreviewProps {
  /** The composer it floats beside; without it, it is above its parent. */
  anchor?: RefObject<HTMLElement | null>;
  rootId: string;
  model: string;
  name: string;
  onClose: () => void;
}

/** What a skill says, by the composer. Mount it with the name as its key. */
export function SkillPreview({ anchor, rootId, model, name, onClose }: SkillPreviewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const read = useCallback(() => readSkill(rootId, model, name), [rootId, model, name]);
  const { data, error } = useRemote(read);

  useEscape(onClose);
  useFitAbove(ref, anchor);
  useLeave(ref);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // A skill chip or card toggles by itself: closed on pointer down, its click would open it again.
      const toggle = target.closest(".skill-chip-open, .skill-card");
      // Floating, only the chips of its own composer are its.
      const own = toggle && (!anchor || anchor.current?.contains(toggle));
      if (!ref.current?.contains(target) && !own) onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [anchor, onClose]);

  // Floating, it lies over dialogs too: it goes once the keyboard is in another place, as one that opened.
  useEffect(() => {
    if (!anchor) return;
    const onFocus = (e: FocusEvent) => {
      const target = e.target as Node;
      if (!anchor.current?.contains(target) && !ref.current?.contains(target)) onClose();
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [anchor, onClose]);

  const preview = (
    <div
      ref={ref}
      className={`skill-popover chat-menu skill-preview${anchor ? " is-floating" : ""}`}
      role="dialog"
      aria-label={`/${name}`}
    >
      {data !== null ? (
        <Markdown text={data} />
      ) : error ? (
        <div className="skill-empty">{error.message}</div>
      ) : (
        <Loading label="Reading the skill">
          <SkeletonText widths={["40%", "92%", "84%", "67%"]} />
        </Loading>
      )}
    </div>
  );
  return anchor ? createPortal(preview, document.body) : preview;
}
