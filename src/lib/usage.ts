import type { ModelUsage } from "./types";

/** Models with a part and a row of their own; the rest share one. */
const TOP = 5;

export interface UsageBreakdown {
  total: number;
  /** The biggest models, biggest first. */
  top: ModelUsage[];
  others: { count: number; tokens: number };
}

const sum = (models: ModelUsage[]) => models.reduce((n, m) => n + m.tokens, 0);

export function breakdown(models: ModelUsage[]): UsageBreakdown {
  const sorted = [...models].sort((a, b) => b.tokens - a.tokens);
  const rest = sorted.slice(TOP);
  return { total: sum(models), top: sorted.slice(0, TOP), others: { count: rest.length, tokens: sum(rest) } };
}

/** `claude-opus-5-6` as "Opus 5.6", the way the model picker writes it; `grok-4.6` as "Grok 4.6". */
export function modelLabel(id: string): string {
  return id
    .replace(/^claude-/, "")
    .replace(/-\d{8}$/, "") // the release date of a pinned version
    .replace(/(\d)-(?=\d)/g, "$1.")
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

export const formatTokens = (tokens: number) => compact.format(tokens);

export function formatShare(share: number): string {
  return share < 0.001 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
}

export function formatRange(since: number, until: number): string {
  const [from, to] = [day.format(since), day.format(until)];
  return from === to ? from : `${from} → ${to}`;
}

// ---------- The half ring ----------

/** Its outer and inner radius, in the chart's own units. */
const OUTER = 220;
const INNER = 144;
/** Space between two parts, and how round their corners are. */
export const GAP = 7;
export const CORNER = 4;
/** The narrowest part, in degrees: less leaves no room between its rounded corners. */
const MIN_ANGLE = 8;

export const CHART = { width: OUTER * 2, height: OUTER };

/**
 * One SVG path per share (they add up to 1), from left to right. The paths are drawn `CORNER`
 * short on every side: a round stroke twice that wide fills it and rounds the corners.
 */
export function halfRing(shares: number[]): string[] {
  const wide = shares.filter((s) => s * 180 >= MIN_ANGLE);
  const left = 180 - MIN_ANGLE * (shares.length - wide.length);
  const scale = left / wide.reduce((n, s) => n + s, 0);
  let from = 0;
  return shares.map((share) => {
    const start = from;
    from += share * 180 >= MIN_ANGLE ? share * scale : MIN_ANGLE;
    return part((start * Math.PI) / 180, (from * Math.PI) / 180);
  });
}

function part(from: number, to: number): string {
  const [outer, inner] = [OUTER - CORNER, INNER + CORNER];
  const inset = GAP / 2 + CORNER;
  const point = (radius: number, angle: number) =>
    `${(OUTER - radius * Math.cos(angle)).toFixed(2)} ${(OUTER - radius * Math.sin(angle)).toFixed(2)}`;
  // The same distance at both radii, so the space between two parts has parallel sides.
  const [o, i] = [Math.asin(inset / outer), Math.asin(inset / inner)];
  return [
    `M${point(outer, from + o)}`,
    `A${outer} ${outer} 0 0 1 ${point(outer, to - o)}`,
    `L${point(inner, to - i)}`,
    `A${inner} ${inner} 0 0 0 ${point(inner, from + i)}Z`,
  ].join("");
}
