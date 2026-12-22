import { useCallback, useEffect, useRef } from "react";
import { readSkill } from "../../lib/commands";
import { useEscape } from "../../lib/useEscape";
import { useFitAbove } from "../../lib/useFitAbove";
import { useLeave } from "../../lib/useLeave";
import { useRemote } from "../../lib/useRemote";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { Markdown } from "./Markdown";

interface SkillPreviewProps {
  rootId: string;
  model: string;
  name: string;
  onClose: () => void;
}

/** What a skill says, above the composer. Mount it with the name as its key. */
export function SkillPreview({ rootId, model, name, onClose }: SkillPreviewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const read = useCallback(() => readSkill(rootId, model, name), [rootId, model, name]);
  const { data, error } = useRemote(read);

  useEscape(onClose);
  useFitAbove(ref);
  useLeave(ref);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // A skill chip or card toggles by itself: closed on pointer down, its click would open it again.
      if (!ref.current?.contains(target) && !target.closest(".skill-chip-open, .skill-card")) onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose]);

  return (
    <div ref={ref} className="skill-popover chat-menu skill-preview" role="dialog" aria-label={`/${name}`}>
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
}
