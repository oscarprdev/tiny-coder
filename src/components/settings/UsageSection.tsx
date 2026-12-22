import { type CSSProperties, type ReactNode, useEffect, useId, useState } from "react";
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
  halfRing,
  modelLabel,
} from "../../lib/usage";
import { useLive } from "../../store/live";
import { reportError } from "../../store/toasts";
import { ProviderIcon } from "../ui/ProviderIcon";

const PROVIDERS: Record<Provider, string> = { claude: "Claude Code", grok: "Grok" };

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
      <p className="settings-lead">Tokens used by every thread in Tiny Coder, cached ones included.</p>
      {stats && (stats.models.length > 0 ? <Usage stats={stats} /> : <p className="text-3">Nothing counted yet. It starts with your next message.</p>)}
    </section>
  );
}

function Usage({ stats }: { stats: UsageStats }) {
  const { total, top, others } = breakdown(stats.models);
  const rows = top.map((m, i) => ({ ...m, color: `var(--chart-${i + 1})`, share: m.tokens / total }));
  const rest = { color: "var(--chart-other)", share: others.tokens / total };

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
        {rows.map(({ model, provider, tokens, color, share }, i) => (
          <li key={`${provider}:${model}`} style={partStyle(color)}>
            <Row name={modelLabel(model)} detail={PROVIDERS[provider]} tokens={tokens} share={share}>
              <span className={`usage-icon${i === 2 ? " is-inverted" : ""}`}>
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
          <Row name="Other models" detail={String(others.count)} tokens={others.tokens} share={rest.share}>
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

/** The chart. The rows below say the same in text, so it is hidden from screen readers. */
function HalfRing({ parts }: { parts: { color: string; share: number }[] }) {
  const id = useId();
  const paths = halfRing(parts.map((p) => p.share));
  return (
    <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} aria-hidden>
      {parts.map(({ color }, i) => (
        <g key={i} style={partStyle(color)}>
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
        </g>
      ))}
    </svg>
  );
}
