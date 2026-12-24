import type { MouseEvent, ReactNode } from "react";

/** Folds the island's fan. `keyboard`: what was pressed is tucked away, so the focus goes to the chip. */
export type Fold = (keyboard: boolean) => void;

export interface IslandItem {
  id: string;
  /** Its place among the cards, from 0 at the top left. The order of `items` itself must not change. */
  rank: number;
  content: (fold: Fold) => ReactNode;
}

/** What the chip does when pressed. */
export interface IslandPress {
  /** It can't be pressed now. */
  off: boolean;
  /** Dimmed, in a row. */
  dim?: boolean;
  /** It opens a panel. */
  opens?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}

/** Another action beside the chip's, in the same row. */
export interface IslandSegment extends IslandPress {
  id: string;
  icon: ReactNode;
  title: string;
  /** Shown while the row is short and has the room (`showsDetail`, `rowSize`). */
  detail?: ReactNode;
  /** The native tooltip. */
  hint?: string;
}

/** What the chip says. */
export interface IslandFace {
  /** Changes with what it speaks of, and the new one fades in. */
  key: string;
  icon: ReactNode;
  title: string;
  detail: ReactNode;
}

/** What the chip grows to hold, over the chat. */
export interface IslandPanel {
  id: string;
  /** Its name, for screen readers. */
  label: string;
  /** The header's, while open. */
  face: IslandFace;
  /** As tall as the room allows, for a transcript; else as tall as its content. */
  fills?: boolean;
  /** It asks something: the second click of a double click presses none of its buttons. */
  asks?: boolean;
  width: number;
  /** The header's own buttons, before Close. */
  extras?: ReactNode;
  content: ReactNode;
  onClose: () => void;
  /** The user opened it: the keyboard goes to it when that opened it, and Esc closes it from anywhere. */
  byUser: boolean;
  /** A click outside closes it. */
  outside: boolean;
}

export interface IslandView {
  /** What the island is about, for screen readers. */
  label: string;
  face: IslandFace;
  /** The chip's native tooltip. */
  hint?: string;
  /** The chip is a two line card. */
  tall?: boolean;
  /** A control beside the face of a `tall` chip. */
  aside?: ReactNode;
  press?: IslandPress;
  /** With any, the island is a row: the chip's `press` first, then these. */
  beside?: IslandSegment[];
  /** The cards behind the chip. */
  items: IslandItem[];
  /** The card standing for those that do not fit; `firstId` is the first of them. */
  more?: (hidden: number, firstId: string, fold: Fold) => ReactNode;
  panel?: IslandPanel;
}
