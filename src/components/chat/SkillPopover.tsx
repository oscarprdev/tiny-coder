import { useLayoutEffect, useRef } from "react";
import type { Skill } from "../../lib/types";

interface SkillPopoverProps {
  skills: Skill[];
  active: number;
  onActive: (index: number) => void;
  onSelect: (skill: Skill) => void;
}

/** The skills list above the composer, as wide as the composer. The textarea keeps focus and drives it. */
export function SkillPopover({ skills, active, onActive, onSelect }: SkillPopoverProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, skills]);

  return (
    // Clicks must not move focus out of the textarea.
    <div className="skill-popover chat-menu" onMouseDown={(e) => e.preventDefault()}>
      {skills.length === 0 ? (
        <div className="skill-empty">No skills found</div>
      ) : (
        <div ref={listRef} className="skill-list" role="listbox" aria-label="Skills">
          {skills.map((skill, i) => (
            <button
              key={skill.name}
              type="button"
              role="option"
              aria-selected={i === active}
              className={`menu-item skill-item${i === active ? " is-active" : ""}`}
              onMouseMove={() => i !== active && onActive(i)}
              onClick={() => onSelect(skill)}
            >
              <span className="skill-name">/{skill.name}</span>
              {skill.description && <span className="skill-desc">{skill.description}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
