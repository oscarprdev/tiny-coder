// Where what floats beside a composer goes. Pure, so it can be tested with `node --test`.

/** Between it and the composer, and it and the window's edge. */
const GAP = 6;
const EDGE = 8;
/** Room that is enough under it: a list with its footer. */
const ENOUGH = 280;
const MIN_HEIGHT = 120;

export interface FloatingBox {
  left: number;
  width: number;
  maxHeight: number;
  /** One of the two, so it stays by the composer however tall it gets. */
  top: number | null;
  bottom: number | null;
}

/** As wide as the composer, under it where there is room, else on the side with more. */
export function floatingBox(composer: { top: number; bottom: number; left: number; width: number }, viewport: number): FloatingBox {
  const below = viewport - composer.bottom - GAP - EDGE;
  const above = composer.top - GAP - EDGE;
  const under = below >= ENOUGH || below >= above;
  return {
    left: composer.left,
    width: composer.width,
    maxHeight: Math.max(MIN_HEIGHT, under ? below : above),
    top: under ? composer.bottom + GAP : null,
    bottom: under ? null : viewport - composer.top + GAP,
  };
}
