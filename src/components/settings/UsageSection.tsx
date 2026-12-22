import { useEffect, useState } from "react";
import { Zap } from "lucide-react";
import * as api from "../../lib/commands";
import type { Provider, UsageStats } from "../../lib/types";
import { breakdown, formatRange, formatShare, formatTokens, modelLabel } from "../../lib/usage";
import { useLive } from "../../store/live";
import { reportError } from "../../store/toasts";
import { type UsageTab, useUi } from "../../store/ui";
import { ProviderIcon } from "../ui/ProviderIcon";
import { PlanView } from "../usage/PlanView";
import { HalfRing, modelColor, partStyle, providerColor, Row, ShareBar, useReveal } from "../usage/UsageChart";

const PROVIDERS: Record<Provider, string> = { claude: "Claude Code", grok: "Grok" };

const TABS: { id: UsageTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "current", label: "Current" },
];

export function UsageSection() {
  const tab = useUi((s) => s.usageTab);
  const setTab = useUi((s) => s.setUsageTab);

  return (
    <section className="settings-section">
      <h2>Usage</h2>
      <div className="scope-toggle usage-tabs" role="radiogroup" aria-label="Usage to show">
        <span className="scope-indicator" aria-hidden />
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={tab === t.id}
            className={`scope-btn${tab === t.id ? " is-on" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "all" ? (
        <AllUsage />
      ) : (
        <>
          <p className="settings-lead">How much of your Claude plan's session and weekly limits is used.</p>
          <PlanView />
        </>
      )}
    </section>
  );
}

function AllUsage() {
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
    <>
      <p className="settings-lead">Tokens used across all projects, cached ones included.</p>
      {stats && (stats.models.length > 0 ? <Usage stats={stats} /> : <p className="text-3">Nothing counted yet. It starts with your next message.</p>)}
    </>
  );
}

function Usage({ stats }: { stats: UsageStats }) {
  const reveal = useReveal();
  const { total, top, others } = breakdown(stats.models);
  const rows = top.map((m, i) => {
    const rank = top.slice(0, i).filter((other) => other.provider === m.provider).length;
    return { ...m, name: modelLabel(m.model), color: modelColor(m.provider, rank), share: m.tokens / total };
  });
  const rest = {
    name: "Other models",
    tokens: others.tokens,
    color: "var(--chart-other)",
    share: others.tokens / total,
  };

  return (
    <div className={`usage${reveal}`}>
      <div className="usage-chart">
        <HalfRing
          parts={(others.count > 0 ? [...rows, rest] : rows).map((p) => ({ ...p, value: formatTokens(p.tokens) }))}
        />
        <div className="usage-total">
          <strong>{formatTokens(total)}</strong>
          <span className="text-3">{formatRange(stats.since, stats.until)}</span>
        </div>
      </div>

      <ul className="usage-list">
        {rows.map(({ model, name, provider, tokens, color, share }, i) => (
          <li key={`${provider}:${model}`} data-provider={provider} style={partStyle(color)}>
            <Row name={name} detail={PROVIDERS[provider]} value={formatTokens(tokens)} sub={formatShare(share)}>
              <span className="usage-icon" style={partStyle(providerColor(provider))}>
                <ProviderIcon provider={provider} size={18} />
              </span>
            </Row>
            <ShareBar share={share} index={i} />
          </li>
        ))}
      </ul>

      {others.count > 0 && (
        <div className="usage-others">
          <Row name={rest.name} detail={String(others.count)} value={formatTokens(rest.tokens)} sub={formatShare(rest.share)}>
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
