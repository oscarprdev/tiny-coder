import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { HEAD_HEIGHT, islandLayout, rowSize, shellSize, showsDetail } from "../../lib/islandLayout";
import { byKeyboard } from "../../lib/modality";
import { useEscape } from "../../lib/useEscape";
import { useIslandSize } from "../../lib/useIslandSize";
import { useReferences } from "../../store/references";
import { IconButton } from "../ui/IconButton";
import { IslandFan } from "./IslandFan";
import { IslandPanelBox } from "./IslandPanelBox";
import type { Fold, IslandSegment, IslandView } from "./islandTypes";

/** How far the veil reaches above the fan (`.island-cover`). */
const VEIL = 24;
/** Room the face leaves at its sides once open, and beside the buttons of a closed card. */
const OPEN_SIDES = 24;
const ASIDE = 28;
/** A press on these leaves an open panel alone. */
const INSIDE =
  ".island, .agent-cards, .agent-stack, .run-label, .agent-backdrop, .menu, .dialog-overlay, .settings-overlay, .search-overlay, .toasts";

/** The composer keeps the focus. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** What a chip or a segment of a row says. */
function Says({ icon, title, detail }: { icon: ReactNode; title: string; detail?: ReactNode }) {
  return (
    <>
      <span className="island-icon" aria-hidden>
        {icon}
      </span>
      <span className="island-title truncate">{title}</span>
      {detail && <span className="island-detail truncate">{detail}</span>}
    </>
  );
}

/**
 * The chip over the composer: one box that says something or offers a row of actions, fans cards out
 * on hover, and grows to hold a panel. It knows nothing of what it shows, which is all in `view`. The button that is the
 * chip is the same one in the open panel's header, so the focus stays on it.
 */
export function ActionIsland({ view }: { view: IslandView }) {
  const { label, hint, tall = false, aside, press, beside = [], items, more, panel } = view;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [fanRoom, setFanRoom] = useState(Infinity);
  const slot = useRef<HTMLDivElement>(null);
  const island = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLDivElement>(null);
  /** The segment pressed last beside the chip, which gets the focus back. */
  const opener = useRef<string | null>(null);
  const face = useRef<HTMLSpanElement>(null);
  const extras = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const fanId = useId();
  const panelId = useId();
  const fans = items.length > 0;
  const row = beside.length > 0;
  const expanded = !panel && fans && (hovered || focused);
  const key = panel?.id ?? null;

  // A panel opening or closing folds the fan, which the pointer may still be over.
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setHovered(false);
    setFocused(false);
  }

  const [grown, setGrown] = useState(false);
  const measured = useIslandSize({ slot, head, face, extras, panel: box }, key, grown);
  const open = measured.ready && panel !== undefined;
  if (grown !== open) setGrown(open);

  // Until its segments are measured, it is sized as a chip.
  const rows = row && measured.segments.length === beside.length + 1 ? rowSize(measured.segments, measured.slot) : null;
  const closed = { slot: measured.slot, room: measured.room, content: measured.content, tall, row: rows?.width };
  const size = shellSize({
    ...closed,
    panel: open ? { room: panel.room, width: panel.width, height: measured.panel } : null,
  });
  // A panel is laid out at its final size from the start, open yet or not.
  const final = panel && shellSize({ ...closed, panel: { ...panel, height: measured.panel } });
  const shownFace = open ? panel.face : view.face;
  const faceMax = open
    ? size.width - OPEN_SIDES - measured.extras
    : (tall ? size.chipWidth - (aside ? ASIDE : 0) : measured.slot) - 22;

  const fold: Fold = (keyboard) => {
    if (keyboard) chip.current?.focus();
    setHovered(false);
    setFocused(false);
  };
  // An open fan closes before what is under it, and so does an open panel.
  useEscape(() => {
    const at = document.activeElement;
    fold(at !== chip.current && (island.current?.contains(at) ?? false));
  }, expanded);
  useEscape(() => panel?.onClose(), Boolean(panel?.byUser));
  // One that opened by itself takes no Esc from what has the focus elsewhere.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || !panel || panel.byUser || e.nativeEvent.isComposing) return;
    if (!e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    panel.onClose();
  };

  const close = useRef(panel?.onClose);
  useEffect(() => {
    close.current = panel?.onClose;
  });
  const closesOutside = Boolean(panel?.outside);
  useEffect(() => {
    if (!closesOutside) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest(INSIDE)) close.current?.();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [closesOutside]);

  // Where the focus goes as a panel comes and goes.
  const before = useRef<string | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = key;
    if (was === key) return;
    const at = document.activeElement;
    // A form that took the focus itself keeps it.
    if (box.current?.contains(at)) return;
    if (panel?.byUser && byKeyboard()) {
      (box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? chip.current)?.focus({ preventScroll: true });
    } else if (was !== null && (at === document.body || island.current?.contains(at))) {
      const from = [...(head.current?.querySelectorAll<HTMLElement>("[data-seg]") ?? [])].find(
        (segment) => segment.dataset.seg === opener.current,
      );
      if (byKeyboard()) (from ?? chip.current)?.focus({ preventScroll: true });
      else useReferences.getState().focusComposer();
    }
  });
  // The island going takes the focus with it: the composer gets it.
  useLayoutEffect(() => {
    const el = island.current;
    return () => {
      if (el?.contains(document.activeElement)) useReferences.getState().focusComposer();
    };
  }, []);
  // A focused card that goes away says nothing of it. When the chip took its place, the focus goes there.
  useEffect(() => {
    if (!focused || island.current?.contains(document.activeElement)) return;
    if (press && document.activeElement === document.body) chip.current?.focus();
    else setFocused(false);
  });

  /** The fan's room is read as it opens. */
  const measureRoom = () => {
    const el = island.current;
    const column = el?.closest(".chat-column");
    if (!expanded && el && column) setFanRoom(el.getBoundingClientRect().top - column.getBoundingClientRect().top - VEIL);
  };
  // What a menu of its own says comes here through React, from outside the island.
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target) || !e.target.matches(":focus-visible")) return;
    measureRoom();
    setFocused(true);
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
  };

  const layout = islandLayout(items.length, measured.slot, fanRoom);
  const cells = layout.shown + (layout.more > 0 ? 1 : 0);
  // The widest row is the first; the veil fades out past it.
  const veilWidth = (cells > 0 ? -2 * layout.place(0).x + layout.cardWidth : layout.cardWidth) + 2 * VEIL;

  const vars = {
    "--chip-w": `${size.chipWidth}px`,
    "--chip-h": `${size.chipHeight}px`,
    "--shell-w": `${size.width}px`,
    "--shell-h": `${size.height}px`,
    "--dock-h": `${size.dockHeight}px`,
    "--face-pad": `${size.pad}px`,
    "--face-max": `${Math.max(0, faceMax)}px`,
  } as CSSProperties;

  return (
    <div ref={slot} className="island-slot">
      <div
        ref={island}
        className={[
          "island",
          press && "is-button",
          fans && "has-items",
          tall && "is-tall",
          row && "is-row",
          rows?.tight && "is-tight",
          rows && !rows.details && "no-details",
        ]
          .filter(Boolean)
          .join(" ")}
        data-state={open ? "open" : expanded ? "fan" : "closed"}
        data-room={panel?.room}
        style={vars}
        role="group"
        aria-label={label}
        onPointerEnter={(e) => {
          if (panel || !e.currentTarget.contains(e.target as Node)) return;
          measureRoom();
          setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      >
        {/* Under the pointer between the cards, so the fan stays open across its gaps. */}
        <span
          className="island-cover"
          style={{ width: veilWidth, height: layout.height + VEIL }}
          onMouseDown={keepFocus}
          aria-hidden
        />
        {/* Rows are far wider than the chip: beside it and under it the pointer keeps them open too. */}
        {expanded && layout.columns > 1 && (
          <span className="island-reach" style={{ width: veilWidth }} onMouseDown={keepFocus} aria-hidden />
        )}
        <div className="island-shell" style={{ zIndex: cells + 2 }}>
          <div ref={head} className="island-head">
            <button
              ref={chip}
              type="button"
              className={`island-chip${row && press?.dim ? " is-dim" : ""}`}
              data-seg={row ? view.face.key : undefined}
              aria-expanded={panel ? true : press ? (press.opens ? false : undefined) : fans ? expanded : undefined}
              aria-controls={panel ? panelId : fans && !press ? fanId : undefined}
              title={panel ? undefined : hint}
              // Not `disabled`, which would drop the focus.
              aria-disabled={!panel && press?.off}
              onMouseDown={keepFocus}
              // Holding Enter must not go on to the next action, which the chip takes up at once.
              onKeyDown={(e) => (press || panel) && e.repeat && e.preventDefault()}
              onClick={(e) => {
                // By the second click of a double click, the chip is something else.
                if (e.detail > 1) return;
                if (panel) return panel.onClose();
                opener.current = null;
                if (press) return press.off ? undefined : press.onClick(e);
                const keyboard = e.detail === 0;
                if (keyboard && expanded) return fold(false);
                measureRoom();
                if (!keyboard) return setHovered(true);
                // A screen reader can press it without focusing it, and the fan stays open by the focus.
                chip.current?.focus();
                setFocused(true);
              }}
            >
              <span ref={face} className="island-face">
                <span key={shownFace.key} className="island-face-content">
                  <Says {...shownFace} />
                </span>
              </span>
            </button>
            {row && (
              // Kept while a panel is open, out of the way: it comes back as it was.
              <div className="island-beside" inert={open} onMouseDown={keepFocus}>
                {beside.map((segment: IslandSegment, i) => (
                  <button
                    key={segment.id}
                    type="button"
                    className={`island-segment${segment.dim ? " is-dim" : ""}`}
                    data-seg={segment.id}
                    title={segment.hint}
                    // Not `disabled`, which would drop the focus.
                    aria-disabled={segment.off}
                    onKeyDown={(e) => e.repeat && e.preventDefault()}
                    onClick={(e) => {
                      // By the second click of a double click, another action may be under the pointer.
                      if (e.detail > 1 || segment.off) return;
                      opener.current = segment.id;
                      segment.onClick(e);
                    }}
                  >
                    <Says
                      icon={segment.icon}
                      title={segment.title}
                      detail={showsDetail(i + 1, beside.length + 1) ? segment.detail : undefined}
                    />
                  </button>
                ))}
              </div>
            )}
            {!panel && aside && (
              <div className="island-aside" onMouseDown={keepFocus}>
                {aside}
              </div>
            )}
            <div ref={extras} className="island-extras" inert={!open} onMouseDown={keepFocus}>
              {panel && (
                <>
                  {panel.extras}
                  <IconButton label="Close" size="sm" onClick={panel.onClose}>
                    <ChevronDown size={14} />
                  </IconButton>
                </>
              )}
            </div>
          </div>
          {panel && final && (
            <IslandPanelBox
              key={panel.id}
              id={panelId}
              label={panel.label}
              box={box}
              asks={panel.room === "flow"}
              style={{
                width: final.width - 2,
                marginLeft: -(final.width - 2) / 2,
                ...(panel.room === "over"
                  ? { height: Math.max(0, final.height - HEAD_HEIGHT - 2) }
                  : { maxHeight: Math.max(0, measured.room - HEAD_HEIGHT - 2) }),
              }}
            >
              {panel.content}
            </IslandPanelBox>
          )}
        </div>
        <IslandFan
          id={fanId}
          items={items}
          more={more}
          layout={layout}
          expanded={expanded}
          chipWidth={size.chipWidth}
          chipHeight={size.chipHeight}
          fold={fold}
        />
      </div>
    </div>
  );
}
