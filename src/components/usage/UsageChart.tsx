// The chart pieces of Settings > Usage; the /usage popover's bars share its reveal.
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Zap } from "lucide-react";
import type { Provider } from "../../lib/types";
import { CHART, CORNER, GAP, halfRing, REVEAL } from "../../lib/usage";
import { useLeave } from "../../lib/useLeave";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Skeleton, SkeletonText } from "../ui/Skeleton";

/** How much of its provider's colour each of its models keeps, biggest first; the rest is white. */
const SHADES = [100, 78, 60, 46, 34];
/** For every model past those. */
const LAST_SHADE = 24;

export const providerColor = (provider: Provider) => `var(--provider-${provider})`;
/** The colour of a provider's model by its place among them, biggest first. */
export const modelColor = (provider: Provider, rank: number) =>
  `color-mix(in srgb, ${providerColor(provider)} ${SHADES[rank] ?? LAST_SHADE}%, white)`;
export const partStyle = (color: string) => ({ "--part": color }) as CSSProperties;

/** Bars later than this start together, so a long list does not keep arriving. */
const MAX_STAGGER = 8;
export const staggerStyle = (i: number) => ({ "--i": Math.min(i, MAX_STAGGER) }) as CSSProperties;

/** Longer than the slowest bar takes to fill. */
const REVEAL_MS = 1700;

/**
 * The class that plays the reveal, only just after mounting: a refresh that adds or moves
 * rows later does not play it again.
 */
export function useReveal(): string {
  const [revealing, setRevealing] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setRevealing(false), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return revealing ? " is-revealing" : "";
}

interface RowProps {
  name: string;
  detail: string;
  value: string;
  sub?: string;
  /** The icon. */
  children: ReactNode;
}

export function Row({ name, detail, value, sub, children }: RowProps) {
  return (
    <div className="usage-row">
      {children}
      <div className="usage-text">
        <span className="truncate" title={name}>
          {name}
        </span>
        <span className="text-2">{detail}</span>
      </div>
      <div className="usage-text is-end">
        <span>{value}</span>
        {sub && <span className="text-2">{sub}</span>}
      </div>
    </div>
  );
}

/** A `Row` and its bar for some of the models to come. */
export function RowsSkeleton() {
  return (
    <div className="usage-list">
      {["40%", "32%", "36%"].map((width) => (
        <div key={width}>
          <div className="usage-row">
            <Skeleton width={34} height={34} />
            <div className="usage-text">
              <SkeletonText widths={[width, "22%"]} />
            </div>
          </div>
          <div className="usage-bar">
            <Skeleton width="100%" height={4} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the others used, then the model's part at the right end. */
export function ShareBar({ share, index }: { share: number; index: number }) {
  return (
    <div className="usage-bar" style={staggerStyle(index)} aria-hidden>
      {share < 1 && <i style={{ flex: 1 - share }} />}
      <i style={{ flex: share }} />
    </div>
  );
}

export interface Part {
  name: string;
  /** What the tooltip says it used. */
  value: string;
  share: number;
  color: string;
  /** None for the part the other models share. */
  provider?: Provider;
}

/** The chart. The rows or bars by it say the same in text, so it is hidden from screen readers. */
export function HalfRing({ parts }: { parts: Part[] }) {
  const id = useId();
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null);
  const used = parts.filter((p) => p.share > 0);
  const paths = halfRing(used.map((p) => p.share));
  const hovered = hover && used[hover.index];
  const follow = (index: number) => (e: PointerEvent) => setHover({ index, x: e.clientX, y: e.clientY });

  return (
    <>
      <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} aria-hidden>
        <mask id={`${id}reveal`} maskUnits="userSpaceOnUse" x={0} y={0} width={CHART.width} height={CHART.height}>
          <path className="usage-reveal" d={REVEAL.d} strokeWidth={REVEAL.width} pathLength={1} />
        </mask>
        <g mask={`url(#${id}reveal)`}>
          {used.map(({ color, provider }, i) => (
            <g
              key={i}
              data-provider={provider}
              style={partStyle(color)}
              onPointerMove={follow(i)}
              onPointerLeave={() => setHover(null)}
            >
              <path className="usage-arc-edge" d={paths[i]} strokeWidth={CORNER * 2 + 2} />
              <linearGradient id={`${id}${i}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className="usage-arc-top" />
                <stop offset="1" className="usage-arc-bottom" />
              </linearGradient>
              <path
                className="usage-arc"
                d={paths[i]}
                fill={`url(#${id}${i})`}
                stroke={`url(#${id}${i})`}
                strokeWidth={CORNER * 2}
              />
              {/* Reaches halfway into the gaps, so the tooltip does not blink between two parts. */}
              <path className="usage-arc-hit" d={paths[i]} strokeWidth={CORNER * 2 + GAP} />
            </g>
          ))}
        </g>
      </svg>
      {hover && hovered && <PartTooltip part={hovered} x={hover.x} y={hover.y} />}
    </>
  );
}

/** The chart before its parts are known: one grey ring, and the two lines inside it. */
export function RingSkeleton() {
  return (
    <div className="usage-chart">
      <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} aria-hidden>
        <path className="usage-arc is-skeleton" d={halfRing([1])[0]} strokeWidth={CORNER * 2} />
      </svg>
      <div className="usage-total">
        <Skeleton width={72} height={22} />
        <SkeletonText widths={["96px"]} />
      </div>
    </div>
  );
}

/** Space between the pointer and its tooltip, and between the tooltip and the window's edges. */
const TIP_OFFSET = 12;
const TIP_MARGIN = 8;

/** Follows the pointer: centered above it, below it when there is no room. */
function PartTooltip({ part, x, y }: { part: Part; x: number; y: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { name, value, provider, color } = part;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    const above = y - h - TIP_OFFSET;
    const left = Math.max(TIP_MARGIN, Math.min(x - w / 2, window.innerWidth - w - TIP_MARGIN));
    el.style.left = `${left}px`;
    el.style.top = `${above < TIP_MARGIN ? y + TIP_OFFSET * 2 : above}px`;
  }, [x, y, name, value]);

  useLeave(ref);

  return createPortal(
    <div ref={ref} className="tooltip usage-tip" data-provider={provider} aria-hidden>
      <span className="usage-icon" style={partStyle(provider ? providerColor(provider) : color)}>
        {provider ? <ProviderIcon provider={provider} size={12} /> : <Zap size={11} fill="currentColor" />}
      </span>
      <span>{name}</span>
      <strong>{value}</strong>
    </div>,
    document.body,
  );
}
