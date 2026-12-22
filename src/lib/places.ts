/** Back and forward between the places visited in a folder's files. No DOM. */

export interface Place {
  path: string;
  /** 1-based. */
  line: number;
}

export interface Places {
  list: Place[];
  index: number;
}

export const NO_PLACES: Places = { list: [], index: -1 };

const MAX = 50;

const same = (a: Place, b: Place) => a.path === b.path && a.line === b.line;

/** Goes to `to`, dropping what was ahead. `from` is the place being left, with the line it has now. */
export function visit(places: Places, from: Place | null, to: Place): Places {
  const list = places.list.slice(0, places.index + 1);
  if (from) {
    if (list[list.length - 1]?.path === from.path) list[list.length - 1] = from;
    else list.push(from);
  }
  const last = list[list.length - 1];
  if (!last || !same(last, to)) list.push(to);
  const kept = list.slice(-MAX);
  return { list: kept, index: kept.length - 1 };
}

/** One step back or forward, or null at the end. `current` is the open file and the caret's line in it. */
export function step(places: Places, delta: -1 | 1, current: string | null, line: number | undefined): Places | null {
  const onPlace = current !== null && places.list[places.index]?.path === current;
  // With something else open, "back" is the current place itself.
  const index = delta < 0 && !onPlace ? places.index : places.index + delta;
  if (index < 0 || index >= places.list.length) return null;
  const list = [...places.list];
  if (onPlace && line !== undefined) list[places.index] = { path: current, line };
  return { list, index };
}

/** Renames places, and drops those `map` gives null for. */
export function rewritePlaces(places: Places, map: (path: string) => string | null): Places {
  const list: Place[] = [];
  let index = -1;
  places.list.forEach((place, i) => {
    const path = map(place.path);
    if (path !== null) {
      const last = list[list.length - 1];
      const next = { path, line: place.line };
      if (!last || !same(last, next)) list.push(next);
    }
    if (i === places.index) index = list.length - 1;
  });
  return { list, index: index < 0 && list.length ? 0 : index };
}
