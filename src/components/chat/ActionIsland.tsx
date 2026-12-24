import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { CARD_HEIGHT, CHIP_HEIGHT, CHIP_WIDTH, islandLayout } from "../../lib/islandLayout";
import { useEscape } from "../../lib/useEscape";

/** How far each tucked card peeks above the chip, how much it shrinks, and how many show. */
const PEEK = 4;
const SHRINK = 0.05;
const PEEKS = 2;
/** How far the veil reaches above the fan (`.island-cover`). */
const VEIL = 24;
/** The composer's width, until the island has measured its own. */
const WIDTH = 780;

/** Folds the island. `keyboard`: what was pressed is tucked away, so the focus goes to the chip. */
export type Fold = (keyboard: boolean) => void;

export interface IslandItem {
  id: string;
  /** Its place among the cards, from 0 at the top left. The order of `items` itself must not change. */
  rank: number;
  content: (fold: Fold) => ReactNode;
}

/** What the chip itself does when pressed: the next thing there is to do. */
export interface IslandPress {
  /** It can't be pressed now. */
  off: boolean;
  /** It shows and hides something: whether that shows now. */
  expanded?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>, fold: Fold) => void;
}

interface ActionIslandProps {
  /** What the island is about, for screen readers. */
  label: string;
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  items: IslandItem[];
  /** The card standing for those that do not fit; `firstId` is the first of them. */
  more: (hidden: number, firstId: string, fold: Fold) => ReactNode;
  /** Makes a click on the chip do this; the `items`, if any, still fan out on hover and focus. */
  press?: IslandPress;
  /** The chip's native tooltip. */
  hint?: string;
}

/**
 * A small badge over the composer with quick information on the chat. The pointer or the keyboard
 * fans its cards out above it. It knows nothing of what it shows: another use renders it with its
 * own icon, title, detail and cards, as `AgentIsland` does, or as a button too with `press`.
 *
 * Cards are placed by `rank` with transforms and rendered in the order of `items`, so one that
 * changes rank slides there: moving its node would cancel the transition.
 */
export function ActionIsland({ label, icon, title, detail, items, more, press, hint }: ActionIslandProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [width, setWidth] = useState(WIDTH);
  const [room, setRoom] = useState(Infinity);
  const slot = useRef<HTMLDivElement>(null);
  const island = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const fanId = useId();
  const fans = items.length > 0;
  const expanded = fans && (hovered || focused);

  useLayoutEffect(() => {
    const el = slot.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fold: Fold = (keyboard) => {
    if (keyboard) chip.current?.focus();
    setHovered(false);
    setFocused(false);
  };
  // An open fan closes before what is under it.
  useEscape(() => {
    const at = document.activeElement;
    fold(at !== chip.current && (island.current?.contains(at) ?? false));
  }, expanded);
  // A focused card that goes away says nothing of it. When the chip took its place, the focus goes there.
  useEffect(() => {
    if (!focused || island.current?.contains(document.activeElement)) return;
    if (press && document.activeElement === document.body) chip.current?.focus();
    else setFocused(false);
  });

  /** The room is read as the fan opens. */
  const measureRoom = () => {
    const el = island.current;
    const column = el?.closest(".chat-column");
    if (!expanded && el && column) setRoom(el.getBoundingClientRect().top - column.getBoundingClientRect().top - VEIL);
  };
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.target.matches(":focus-visible")) return;
    measureRoom();
    setFocused(true);
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
  };

  const { columns, cardWidth, shown, more: hidden, height, place } = islandLayout(items.length, width, room);
  const cells = shown + (hidden > 0 ? 1 : 0);
  // The widest row is the first; the veil fades out past it.
  const veilWidth = (cells > 0 ? -2 * place(0).x + cardWidth : cardWidth) + 2 * VEIL;

  const card = (key: string, rank: number, fits: boolean, content: ReactNode) => {
    // 1 is the nearest to the chip: the last card.
    const depth = fits ? cells - rank : PEEKS + 1;
    const step = Math.min(depth, PEEKS);
    const { x, y } = expanded && fits ? place(rank) : { x: 0, y: -PEEK * step };
    const scale = expanded && fits ? 1 : (CHIP_WIDTH * (1 - SHRINK * step)) / Math.max(cardWidth, 1);
    const buried = expanded ? !fits : depth > PEEKS;
    const style: CSSProperties = {
      width: cardWidth,
      height: CARD_HEIGHT,
      marginLeft: -cardWidth / 2,
      transform: `translate(${x}px, ${y}px) scale(${scale})`,
      // The nearest to the chip lies over those behind it.
      zIndex: fits ? rank + 1 : 0,
    };
    return (
      <div
        key={key}
        className={`island-card${buried ? " is-buried" : ""}`}
        style={style}
        inert={!expanded || !fits}
        data-morph="box"
      >
        <div className="island-card-content">{content}</div>
      </div>
    );
  };

  const firstHidden = hidden > 0 ? items.find((item) => item.rank === shown) : undefined;

  return (
    <div ref={slot} className="island-slot">
      <div
        ref={island}
        className={`island${expanded ? " is-open" : ""}${press ? " is-button" : ""}${fans ? "" : " is-bare"}`}
        style={{ minWidth: CHIP_WIDTH, height: CHIP_HEIGHT }}
        role="group"
        aria-label={label}
        // The composer keeps the focus.
        onMouseDown={(e) => e.preventDefault()}
        onPointerEnter={() => {
          measureRoom();
          setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {/* Under the pointer between the cards, so the fan stays open across its gaps. */}
        <span className="island-cover" style={{ width: veilWidth, height: height + VEIL }} aria-hidden />
        {/* Rows are far wider than the chip: beside it and under it the pointer keeps them open too. */}
        {expanded && columns > 1 && <span className="island-reach" style={{ width: veilWidth }} aria-hidden />}
        <button
          ref={chip}
          type="button"
          className="island-chip"
          style={{ zIndex: cells + 2 }}
          aria-expanded={fans ? expanded : press?.expanded}
          aria-controls={fans ? fanId : undefined}
          title={hint}
          // Not `disabled`, which would drop the focus.
          aria-disabled={press?.off}
          // Holding Enter must not go on to the next action, which the chip takes up at once.
          onKeyDown={(e) => press && e.repeat && e.preventDefault()}
          onClick={(e) => {
            if (press) return press.off ? undefined : press.onClick(e, fold);
            const keyboard = e.detail === 0;
            if (keyboard && expanded) return fold(false);
            measureRoom();
            if (!keyboard) return setHovered(true);
            // A screen reader can press it without focusing it, and the fan stays open by the focus.
            chip.current?.focus();
            setFocused(true);
          }}
        >
          <span className="island-icon" aria-hidden>
            {icon}
          </span>
          <span className="island-title truncate">{title}</span>
          {detail && <span className="island-detail truncate">{detail}</span>}
        </button>
        <div id={fanId} className="island-fan">
          {items.map((item) => {
            const fits = item.rank < shown;
            return card(item.id, item.rank, fits, fits && item.content(fold));
          })}
          {firstHidden && card("+more", shown, true, more(hidden, firstHidden.id, fold))}
        </div>
      </div>
    </div>
  );
}
