import type { CSSProperties, ReactNode } from "react";
import { CARD_HEIGHT, type IslandLayout } from "../../lib/islandLayout";
import type { Fold, IslandView } from "./islandTypes";

/** How far each tucked card peeks above the chip, how much it shrinks, and how many show. */
const PEEK = 4;
const SHRINK = 0.05;
const PEEKS = 2;

interface IslandFanProps extends Pick<IslandView, "items" | "more"> {
  id: string;
  layout: IslandLayout;
  expanded: boolean;
  chipWidth: number;
  chipHeight: number;
  fold: Fold;
}

/**
 * The cards behind the chip, placed by `rank` with transforms and rendered in the order of `items`,
 * so one that changes rank slides there: moving its node would cancel the transition.
 */
export function IslandFan({ id, items, more, layout, expanded, chipWidth, chipHeight, fold }: IslandFanProps) {
  const { cardWidth, shown, more: hidden, place } = layout;
  const cells = shown + (hidden > 0 ? 1 : 0);
  const firstHidden = hidden > 0 ? items.find((item) => item.rank === shown) : undefined;

  const card = (key: string, rank: number, fits: boolean, content: ReactNode) => {
    // 1 is the nearest to the chip: the last card.
    const depth = fits ? cells - rank : PEEKS + 1;
    const step = Math.min(depth, PEEKS);
    const { x, y } = expanded && fits ? place(rank) : { x: 0, y: -PEEK * step };
    // Never larger than itself, under a chip wider than a card.
    const scale = expanded && fits ? 1 : Math.min(1, chipWidth / Math.max(cardWidth, 1)) * (1 - SHRINK * step);
    const buried = expanded ? !fits : depth > PEEKS;
    const style: CSSProperties = {
      width: cardWidth,
      height: CARD_HEIGHT,
      marginLeft: -cardWidth / 2,
      // Its top on the chip's, whatever the island's height.
      bottom: chipHeight - CARD_HEIGHT,
      transform: `translate(${x}px, ${y}px) scale(${scale})`,
      // The nearest to the chip lies over those behind it.
      zIndex: fits ? rank + 1 : 0,
    };
    return (
      <div key={key} className={`island-card${buried ? " is-buried" : ""}`} style={style} inert={!expanded || !fits}>
        <div className="island-card-content">{content}</div>
      </div>
    );
  };

  return (
    // The composer keeps the focus.
    <div id={id} className="island-fan" onMouseDown={(e) => e.preventDefault()}>
      {items.map((item) => {
        const fits = item.rank < shown;
        return card(item.id, item.rank, fits, fits && item.content(fold));
      })}
      {firstHidden && card("+more", shown, true, more?.(hidden, firstHidden.id, fold))}
    </div>
  );
}
