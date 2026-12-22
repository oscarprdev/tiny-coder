import { useLayoutEffect, useRef } from "react";
import { BookOpen, BrushCleaning, ChartPie, FoldVertical, type LucideIcon } from "lucide-react";
import type { CommandId, SlashItem, SlashSection } from "../../lib/slash";
import { HoverList } from "../ui/HoverList";
import { useTooltip } from "../ui/Tooltip";

/** `summarize` folds the thread up; `clean` wipes it. */
const COMMAND_ICONS: Record<CommandId, LucideIcon> = {
  summarize: FoldVertical,
  clean: BrushCleaning,
  usage: ChartPie,
};

interface SkillPopoverProps {
  sections: SlashSection[];
  /** Index into the sections' rows in the order shown. */
  active: number;
  onActive: (index: number) => void;
  onSelect: (item: SlashItem) => void;
  /** Why a command cannot run, when it cannot (shown as its tooltip). */
  commandOff: (id: CommandId) => string | null;
}

/** The commands and skills list above the composer, as wide as the composer. The composer's field keeps focus and drives it. */
export function SkillPopover({ sections, active, onActive, onSelect, commandOff }: SkillPopoverProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, sections]);

  let index = 0;
  return (
    // Clicks must not move focus out of the composer's field.
    <div className="skill-popover chat-menu" onMouseDown={(e) => e.preventDefault()}>
      {sections.length === 0 ? (
        <div className="skill-empty">No commands or skills found</div>
      ) : (
        <HoverList ref={listRef} className="skill-list" role="listbox" aria-label="Commands and skills">
          {sections.map((section) => (
            <div key={section.title} className="list-section" role="group" aria-label={section.title}>
              <div className="skill-section" role="presentation">
                {section.title}
              </div>
              {section.items.map((item) => {
                const i = index++;
                return (
                  <SlashRow
                    key={item.kind === "command" ? `command:${item.id}` : `${item.skill.scope}:${item.name}`}
                    item={item}
                    index={i}
                    active={i === active}
                    disabledReason={item.kind === "command" ? commandOff(item.id) : null}
                    onActive={onActive}
                    onSelect={onSelect}
                  />
                );
              })}
            </div>
          ))}
        </HoverList>
      )}
    </div>
  );
}

interface SlashRowProps {
  item: SlashItem;
  index: number;
  active: boolean;
  disabledReason: string | null;
  onActive: (index: number) => void;
  onSelect: (item: SlashItem) => void;
}

function SlashRow({ item, index, active, disabledReason, onActive, onSelect }: SlashRowProps) {
  const tip = useTooltip(disabledReason ?? "");
  const Icon = item.kind === "command" ? COMMAND_ICONS[item.id] : BookOpen;
  return (
    <>
      <button
        type="button"
        role="option"
        data-index={index}
        aria-selected={active}
        aria-disabled={disabledReason !== null}
        className={`menu-item skill-item${active ? " is-active" : ""}${disabledReason ? " is-disabled" : ""}`}
        onMouseMove={() => !active && onActive(index)}
        onClick={() => !disabledReason && onSelect(item)}
        {...(disabledReason ? tip.handlers : {})}
      >
        <span className="skill-icon">
          {/* A skill's book is the one on its card in the history, gray included. */}
          {item.kind === "command" ? <Icon size={15} /> : <Icon size={14} className="skill-card-icon" />}
        </span>
        <span className="skill-name">/{item.name}</span>
        {item.description && <span className="skill-desc">{item.description}</span>}
      </button>
      {disabledReason && tip.tooltip}
    </>
  );
}
