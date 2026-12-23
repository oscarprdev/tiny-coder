import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { BookOpen, BrushCleaning, ChartPie, ChevronDown, FoldVertical, type LucideIcon } from "lucide-react";
import { PROVIDERS } from "../../lib/providers";
import { reveal } from "../../lib/reveal";
import {
  headingKey,
  isFoldable,
  itemKey,
  nextReveal,
  type CommandId,
  type FoldableSection,
  type SlashItem,
  type SlashRow,
  type SlashSection,
} from "../../lib/slash";
import type { Provider } from "../../lib/types";
import { useFitAbove } from "../../lib/useFitAbove";
import { useLeave } from "../../lib/useLeave";
import { HoverList } from "../ui/HoverList";
import { useTooltip } from "../ui/Tooltip";

/** `summarize` folds the thread up; `clean` wipes it. */
const COMMAND_ICONS: Record<CommandId, LucideIcon> = {
  summarize: FoldVertical,
  clean: BrushCleaning,
  usage: ChartPie,
};

/** Rows after this many appear together, so a long section does not trail behind its fold. */
const STAGGER_MAX = 6;

interface SkillPopoverProps {
  sections: SlashSection[];
  /** The sections' rows the arrow keys walk. */
  rows: SlashRow[];
  /** Index into `rows`. */
  active: number;
  /** The provider the built-in skills are of. */
  provider: Provider;
  onActive: (index: number) => void;
  onSelect: (item: SlashItem) => void;
  onToggle: (section: FoldableSection) => void;
  /** Why a command cannot run, when it cannot (shown as its tooltip). */
  commandOff: (id: CommandId) => string | null;
}

/** The commands and skills list above the composer, as wide as the composer. The composer's field keeps focus and drives it. */
export function SkillPopover({ sections, rows, active, provider, onActive, onSelect, onToggle, commandOff }: SkillPopoverProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  useFitAbove(popover);
  useLeave(popover);

  useLayoutEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, rows]);

  const previous = useRef(sections);
  /** The section to scroll to when its fold ends. */
  const revealing = useRef<FoldableSection | null>(null);
  useLayoutEffect(() => {
    revealing.current = nextReveal(revealing.current, previous.current, sections);
    previous.current = sections;
  });

  // Rows of folded sections have no index: the arrows and the pointer skip them.
  const indexes = new Map(rows.map((row, i) => [row.key, i]));

  const row = (section: SlashSection, item: SlashItem, position: number) => {
    const key = itemKey(section.id, item);
    const index = indexes.get(key);
    return (
      <SkillRow
        key={key}
        item={item}
        index={index}
        active={index === active}
        disabledReason={item.kind === "command" ? commandOff(item.id) : null}
        // `--i` staggers the rows on the way in, `--r` in reverse on the way out.
        style={
          {
            "--i": Math.min(position, STAGGER_MAX),
            "--r": Math.min(section.items.length - 1 - position, STAGGER_MAX),
          } as CSSProperties
        }
        onActive={onActive}
        onSelect={onSelect}
      />
    );
  };

  return (
    // Clicks must not move focus out of the composer's field.
    <div ref={popover} className="skill-popover chat-menu is-list" onMouseDown={(e) => e.preventDefault()}>
      {sections.length === 0 ? (
        <div className="skill-empty">No commands or skills found</div>
      ) : (
        <HoverList ref={listRef} className="skill-list" role="listbox" aria-label="Commands and skills">
          {sections.map((section) => {
            const { id, title, open, toggles } = section;
            const items = section.items.map((item, i) => row(section, item, i));
            if (!isFoldable(id)) {
              return (
                <div key={id} className="list-section" role="group" aria-label={title}>
                  <div className="skill-section" role="presentation">
                    {title}
                  </div>
                  {items}
                </div>
              );
            }
            const index = indexes.get(headingKey(id));
            return (
              <div key={id} role="group" aria-label={title}>
                <button
                  type="button"
                  data-index={index}
                  aria-expanded={open}
                  // A query shows every match, so there is nothing to fold.
                  aria-disabled={!toggles}
                  className={`menu-item skill-item skill-heading${index !== undefined && index === active ? " is-active" : ""}`}
                  onMouseMove={() => index !== undefined && index !== active && onActive(index)}
                  onClick={() => toggles && onToggle(id)}
                >
                  <span>{title}</span>
                  {id === "builtin" && <span className="skill-provider">{PROVIDERS[provider].name}</span>}
                  {toggles && <ChevronDown size={12} className="model-caret skill-caret" />}
                </button>
                <div
                  className={`collapse skill-fold${open ? " is-open" : ""}`}
                  inert={!open}
                  // Once it has its full height there is something to scroll to.
                  onTransitionEnd={(e) => {
                    if (!open || revealing.current !== id || e.target !== e.currentTarget || !listRef.current) return;
                    revealing.current = null;
                    reveal(e.currentTarget.parentElement!, listRef.current);
                  }}
                >
                  <div className="collapse-inner">
                    <div className="list-section skill-fold-list">{items}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </HoverList>
      )}
    </div>
  );
}

interface SkillRowProps {
  item: SlashItem;
  /** Its place among the rows; none while its section is folded. */
  index: number | undefined;
  active: boolean;
  disabledReason: string | null;
  style: CSSProperties;
  onActive: (index: number) => void;
  onSelect: (item: SlashItem) => void;
}

function SkillRow({ item, index, active, disabledReason, style, onActive, onSelect }: SkillRowProps) {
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
        style={style}
        onMouseMove={() => index !== undefined && !active && onActive(index)}
        onClick={() => !disabledReason && onSelect(item)}
        {...(disabledReason ? tip.handlers : {})}
      >
        <span className="skill-icon">
          <Icon size={14} />
        </span>
        <span className="skill-name">/{item.name}</span>
        {item.description && <span className="skill-desc">{item.description}</span>}
      </button>
      {disabledReason && tip.tooltip}
    </>
  );
}
