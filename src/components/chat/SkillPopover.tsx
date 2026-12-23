import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { BookOpen, BrushCleaning, ChartPie, ChevronDown, FoldVertical, Settings, type LucideIcon } from "lucide-react";
import { PROVIDERS } from "../../lib/providers";
import { reveal } from "../../lib/reveal";
import {
  headingKey,
  isFoldable,
  itemKey,
  nextReveal,
  SETTINGS_ROW,
  type CommandId,
  type FoldableSection,
  type SlashItem,
  type SlashRow,
  type SlashSection,
} from "../../lib/slash";
import type { Mark } from "../../lib/skillTokens";
import type { Provider } from "../../lib/types";
import { useFitAbove } from "../../lib/useFitAbove";
import { useLeave } from "../../lib/useLeave";
import { HoverList } from "../ui/HoverList";
import { McpIcon } from "../ui/McpIcon";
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
  /** The composer it floats beside; without it, it is above its parent. */
  anchor?: RefObject<HTMLElement | null>;
  /** What opened it: `/` lists commands and skills, `@` MCP servers. */
  mark: Mark;
  /** Said when there is nothing to list. */
  empty: string;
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
  /** Why a row cannot be picked, when it cannot (shown as its tooltip). */
  itemOff: (item: SlashItem) => string | null;
}

/** The list of commands and skills, or of MCP servers, by the composer, as wide as it. The composer's field keeps focus and drives it. */
export function SkillPopover({ anchor, mark, empty, sections, rows, active, provider, onActive, onSelect, onToggle, itemOff }: SkillPopoverProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  useFitAbove(popover, anchor);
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
        disabledReason={itemOff(item)}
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

  const list = (
    // Clicks must not move focus out of the composer's field.
    <div
      ref={popover}
      className={`skill-popover chat-menu is-list${anchor ? " is-floating" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
    >
      {sections.length === 0 ? (
        <div className="skill-empty">{empty}</div>
      ) : (
        <HoverList ref={listRef} className="skill-list" role="listbox" aria-label={mark === "@" ? "MCP servers" : "Commands and skills"}>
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
      {mark === "@" && (
        <div className="skill-footer">
          <SkillRow
            item={SETTINGS_ROW.item}
            index={indexes.get(SETTINGS_ROW.key)}
            active={rows[active]?.key === SETTINGS_ROW.key}
            disabledReason={null}
            onActive={onActive}
            onSelect={onSelect}
          />
        </div>
      )}
    </div>
  );
  // On the page, so nothing that scrolls around the composer cuts it off.
  return anchor ? createPortal(list, document.body) : list;
}

interface SkillRowProps {
  item: SlashItem;
  /** Its place among the rows; none while its section is folded. */
  index: number | undefined;
  active: boolean;
  disabledReason: string | null;
  style?: CSSProperties;
  onActive: (index: number) => void;
  onSelect: (item: SlashItem) => void;
}

function RowIcon({ item }: { item: SlashItem }) {
  if (item.kind === "server") return <McpIcon id={item.name} />;
  const Icon = item.kind === "command" ? COMMAND_ICONS[item.id] : item.kind === "settings" ? Settings : BookOpen;
  return <Icon size={14} />;
}

function SkillRow({ item, index, active, disabledReason, style, onActive, onSelect }: SkillRowProps) {
  const tip = useTooltip(disabledReason ?? "");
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
          <RowIcon item={item} />
        </span>
        <span className="skill-name">{item.kind === "settings" ? item.name : `${item.kind === "server" ? "@" : "/"}${item.name}`}</span>
        {item.description && <span className="skill-desc">{item.description}</span>}
      </button>
      {disabledReason && tip.tooltip}
    </>
  );
}
