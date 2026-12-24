import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { SegmentText } from "./islandLayout";

/** The space under the island: `--dock-gap` in app.css. */
const DOCK_GAP = 8;

interface Measured {
  /** What the island may be wide. */
  slot: number;
  /** From the chat column's top to the island's bottom. */
  room: number;
  /** The closed face's own width. */
  content: number;
  /** What each segment of a closed row says. */
  segments: SegmentText[];
  /** The open header's buttons. */
  extras: number;
  /** The panel's own height. */
  panel: number;
}

const START: Measured = { slot: 780, room: Infinity, content: 0, segments: [], extras: 0, panel: 0 };

interface IslandParts {
  slot: RefObject<HTMLElement | null>;
  head: RefObject<HTMLElement | null>;
  face: RefObject<HTMLElement | null>;
  extras: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
}

/** Its natural width, also while it is cut or hidden. */
const textWidth = (segment: Element, part: string) => segment.querySelector(part)?.scrollWidth ?? 0;

/**
 * What the island's size is made of, in whole pixels and set only on change. It reads again after
 * every render, as segments come and go. `ready` turns true once it was measured closed, so one that
 * starts open grows out of its chip.
 */
export function useIslandSize({ slot, head, face, extras, panel }: IslandParts, panelId: string | null, open: boolean) {
  const [size, setSize] = useState(START);
  const [ready, setReady] = useState(false);
  const last = useRef(START);

  const measure = useCallback(() => {
    const el = slot.current;
    if (!el) return;
    const column = el.closest(".chat-column");
    const dock = el.parentElement;
    const was = last.current;
    // Reading these also has the closed styles computed, which the opening transitions from.
    const next: Measured = {
      slot: el.clientWidth,
      room:
        column && dock
          ? Math.floor(dock.getBoundingClientRect().bottom - column.getBoundingClientRect().top) - DOCK_GAP
          : START.room,
      // Open, the face says something else: the closed one is the one to go back to.
      content: open ? was.content : (face.current?.offsetWidth ?? 0),
      segments: open
        ? was.segments
        : [...(head.current?.querySelectorAll("[data-seg]") ?? [])].map((segment) => ({
            title: textWidth(segment, ".island-title"),
            detail: textWidth(segment, ".island-detail"),
          })),
      extras: extras.current?.offsetWidth ?? 0,
      panel: panel.current?.offsetHeight ?? 0,
    };
    if (JSON.stringify(next) === JSON.stringify(was)) return;
    last.current = next;
    setSize(next);
  }, [slot, head, face, extras, panel, open]);

  useLayoutEffect(measure);

  // What changes its size with nothing rendered here.
  useLayoutEffect(() => {
    const el = slot.current;
    if (!el) return;
    const column = el.closest(".chat-column");
    const composer = column?.querySelector(":scope > .composer-slot");
    const observer = new ResizeObserver(measure);
    for (const part of [el, column, composer, face.current, extras.current, panel.current]) {
      if (part) observer.observe(part);
    }
    return () => observer.disconnect();
  }, [slot, face, extras, panel, panelId, measure]);

  useLayoutEffect(() => setReady(true), []);

  return { ...size, ready };
}
