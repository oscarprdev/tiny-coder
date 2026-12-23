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

/**
 * A model id the way the model picker writes it: `claude-opus-5-6` as "Opus 5.6", `grok-4.6` as
 * "Grok 4.6" and `gpt-6.2-sol` as "GPT-6.2-Sol".
 */
export function modelLabel(id: string): string {
  const words = id
    .replace(/^claude-/, "")
    .replace(/-\d{8}$/, "") // the release date of a pinned version
    .replace(/(\d)-(?=\d)/g, "$1.")
    .split("-")
    .map((word) => (word === "gpt" ? "GPT" : word.charAt(0).toUpperCase() + word.slice(1)));
  return words.join(words[0] === "GPT" ? "-" : " ");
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

export function formatPercent(percent: number): string {
  return percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`;
}

/** "Resets in 2h 15m", in days and hours from a day on; null when it can't be read. */
export function formatReset(resetsAt: string | null, now: number): string | null {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  if (Number.isNaN(at)) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  if (minutes <= 0) return "Resets now";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const parts = days > 0 ? [`${days}d`, hours && `${hours}h`] : [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`];
  return `Resets in ${parts.filter(Boolean).join(" ")}`;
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

/** The arc a mask draws from left to right to reveal the ring: down its middle, a little thicker. */
const MIDDLE = (OUTER + INNER) / 2;
export const REVEAL = {
  d: `M${OUTER - MIDDLE} ${OUTER}A${MIDDLE} ${MIDDLE} 0 0 1 ${OUTER + MIDDLE} ${OUTER}`,
  width: OUTER - INNER + CORNER * 2,
};

/**
 * One SVG path per share (they add up to 1), from left to right. The paths are drawn `CORNER`
 * short on every side: a round stroke twice that wide fills it and rounds the corners.
 * Nothing to draw when no share is above zero.
 */
export function halfRing(shares: number[]): string[] {
  if (!shares.some((s) => s > 0)) return [];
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
