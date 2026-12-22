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
import * as api from "../../lib/commands";
import type { Provider, UsageStats } from "../../lib/types";
import {
  breakdown,
  CHART,
  CORNER,
  formatRange,
  formatShare,
  formatTokens,
  GAP,
  halfRing,
  modelLabel,
} from "../../lib/usage";
import { useLive } from "../../store/live";
import { reportError } from "../../store/toasts";
import { ProviderIcon } from "../ui/ProviderIcon";

const PROVIDERS: Record<Provider, string> = { claude: "Claude Code", grok: "Grok" };

/** How much of its provider's colour each of its models keeps, biggest first; the rest is white. */
const SHADES = [100, 78, 60, 46, 34];

const providerColor = (provider: Provider) => `var(--provider-${provider})`;
const partStyle = (color: string) => ({ "--part": color }) as CSSProperties;

export function UsageSection() {
  const [stats, setStats] = useState<UsageStats | null>(null);
  // A turn is counted when it ends, so read again whenever one does.
  const running = useLive((s) => Object.keys(s.turns).length);

  useEffect(() => {
    let current = true;
    api
      .getUsage()
      .then((next) => current && setStats(next))
      .catch(reportError);
    return () => {
      current = false;
    };
  }, [running]);

  return (
    <section className="settings-section">
      <h2>Usage</h2>
      <p className="settings-lead">Tokens used across all projects, cached ones included.</p>
      {stats && (stats.models.length > 0 ? <Usage stats={stats} /> : <p className="text-3">Nothing counted yet. It starts with your next message.</p>)}
    </section>
  );
}

function Usage({ stats }: { stats: UsageStats }) {
  const { total, top, others } = breakdown(stats.models);
  const rows = top.map((m, i) => {
    const rank = top.slice(0, i).filter((other) => other.provider === m.provider).length;
    const color = `color-mix(in srgb, ${providerColor(m.provider)} ${SHADES[rank]}%, white)`;
    return { ...m, name: modelLabel(m.model), color, share: m.tokens / total };
  });
  const rest = {
    name: "Other models",
    tokens: others.tokens,
    color: "var(--chart-other)",
    share: others.tokens / total,
  };

  return (
    <div className="usage">
      <div className="usage-chart">
        <HalfRing parts={others.count > 0 ? [...rows, rest] : rows} />
        <div className="usage-total">
          <strong>{formatTokens(total)}</strong>
          <span className="text-3">{formatRange(stats.since, stats.until)}</span>
        </div>
      </div>

      <ul className="usage-list">
        {rows.map(({ model, name, provider, tokens, color, share }) => (
          <li key={`${provider}:${model}`} data-provider={provider} style={partStyle(color)}>
            <Row name={name} detail={PROVIDERS[provider]} tokens={tokens} share={share}>
              <span className="usage-icon" style={partStyle(providerColor(provider))}>
                <ProviderIcon provider={provider} size={18} />
              </span>
            </Row>
            <div className="usage-bar" aria-hidden>
              {share < 1 && <i style={{ flex: 1 - share }} />}
              <i style={{ flex: share }} />
            </div>
          </li>
        ))}
      </ul>

      {others.count > 0 && (
        <div className="usage-others">
          <Row name={rest.name} detail={String(others.count)} tokens={rest.tokens} share={rest.share}>
            <span className="usage-stack">
              {Array.from({ length: Math.min(others.count, 3) }, (_, i) => (
                <span key={i} className="usage-icon">
                  <Zap size={16} fill="currentColor" />
                </span>
              ))}
            </span>
          </Row>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  name: string;
  detail: string;
  tokens: number;
  share: number;
  /** The icon. */
  children: ReactNode;
}

function Row({ name, detail, tokens, share, children }: RowProps) {
  return (
    <div className="usage-row">
      {children}
      <div className="usage-text">
        <span className="truncate">{name}</span>
        <span className="text-3">{detail}</span>
      </div>
      <div className="usage-text is-end">
        <span>{formatTokens(tokens)}</span>
        <span className="text-3">{formatShare(share)}</span>
      </div>
    </div>
  );
}

interface Part {
  name: string;
  tokens: number;
  share: number;
  color: string;
  /** None for the part the other models share. */
  provider?: Provider;
}

/** The chart. The rows below say the same in text, so it is hidden from screen readers. */
function HalfRing({ parts }: { parts: Part[] }) {
  const id = useId();
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null);
  const paths = halfRing(parts.map((p) => p.share));
  const hovered = hover && parts[hover.index];
  const follow = (index: number) => (e: PointerEvent) => setHover({ index, x: e.clientX, y: e.clientY });

  return (
    <>
      <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} aria-hidden>
        {parts.map(({ color, provider }, i) => (
          <g key={i} style={partStyle(color)} onPointerMove={follow(i)} onPointerLeave={() => setHover(null)}>
            {provider === "grok" && <path className="usage-arc-edge" d={paths[i]} strokeWidth={CORNER * 2 + 2} />}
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
      </svg>
      {hover && hovered && <PartTooltip part={hovered} x={hover.x} y={hover.y} />}
    </>
  );
}

/** Space between the pointer and its tooltip, and between the tooltip and the window's edges. */
const TIP_OFFSET = 12;
const TIP_MARGIN = 8;

/** Follows the pointer: centered above it, below it when there is no room. */
function PartTooltip({ part, x, y }: { part: Part; x: number; y: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { name, tokens, provider, color } = part;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    const above = y - h - TIP_OFFSET;
    const left = Math.max(TIP_MARGIN, Math.min(x - w / 2, window.innerWidth - w - TIP_MARGIN));
    el.style.left = `${left}px`;
    el.style.top = `${above < TIP_MARGIN ? y + TIP_OFFSET * 2 : above}px`;
  }, [x, y, name, tokens]);

  return createPortal(
    <div ref={ref} className="tooltip usage-tip" data-provider={provider} aria-hidden>
      <span className="usage-icon" style={partStyle(provider ? providerColor(provider) : color)}>
        {provider ? <ProviderIcon provider={provider} size={12} /> : <Zap size={11} fill="currentColor" />}
      </span>
      <span>{name}</span>
      <strong>{formatTokens(tokens)}</strong>
    </div>,
    document.body,
  );
}
