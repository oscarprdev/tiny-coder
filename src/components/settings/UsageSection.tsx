import { useEffect, useState } from "react";
import { Zap } from "lucide-react";
import * as api from "../../lib/commands";
import { PROVIDERS } from "../../lib/providers";
import type { UsageStats } from "../../lib/types";
import { breakdown, formatRange, formatShare, formatTokens, modelLabel } from "../../lib/usage";
import { useLive } from "../../store/live";
import { type UsageTab, useUi } from "../../store/ui";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ReadError } from "../ui/ReadError";
import { Segmented } from "../ui/Segmented";
import { Loading } from "../ui/Skeleton";
import { PlanView } from "../usage/PlanView";
import {
  HalfRing,
  modelColor,
  partStyle,
  providerColor,
  RingSkeleton,
  Row,
  RowsSkeleton,
  ShareBar,
  useReveal,
} from "../usage/UsageChart";
import { SettingsPage } from "./parts";

const TABS: { id: UsageTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "current", label: "Current" },
];

const LEAD: Record<UsageTab, string> = {
  all: "Tokens used across all projects, cached ones included.",
  current: "How much of each plan's limits is used.",
};

export function UsageSection() {
  const tab = useUi((s) => s.usageTab);
  const setTab = useUi((s) => s.setUsageTab);

  return (
    <SettingsPage title="Usage" lead={LEAD[tab]}>
      <Segmented label="Usage to show" options={TABS} value={tab} onChange={setTab} />
      <div className="usage-tab">{tab === "all" ? <AllUsage /> : <PlanView />}</div>
    </SettingsPage>
  );
}

function AllUsage() {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [failed, setFailed] = useState(false);
  /** Reads again when it goes up. */
  const [attempt, setAttempt] = useState(0);
  // A turn is counted when it ends, so read again whenever one does. By when each started, as a
  // queued message starts the next one right away.
  const running = useLive((s) => Object.values(s.turns).map((t) => t.startedAt).join());

  useEffect(() => {
    let current = true;
    setFailed(false);
    api
      .getUsage()
      .then((next) => current && setStats(next))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [running, attempt]);

  return (
    <>
      {failed && <ReadError message="Couldn't read your usage" onRetry={() => setAttempt((n) => n + 1)} />}
      {!stats ? (
        !failed && <UsageSkeleton />
      ) : stats.models.length > 0 ? (
        <Usage stats={stats} />
      ) : (
        <p className="settings-note">Nothing counted yet. It starts with your next message.</p>
      )}
    </>
  );
}

function UsageSkeleton() {
  return (
    <Loading label="Loading usage" className="usage is-late">
      <RingSkeleton />
      <RowsSkeleton />
    </Loading>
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
          <span className="text-2">{formatRange(stats.since, stats.until)}</span>
        </div>
      </div>

      <ul className="usage-list">
        {rows.map(({ model, name, provider, tokens, color, share }, i) => (
          <li key={`${provider}:${model}`} data-provider={provider} style={partStyle(color)}>
            <Row name={name} detail={PROVIDERS[provider].name} value={formatTokens(tokens)} sub={formatShare(share)}>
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
          <Row
            name={rest.name}
            detail={others.count === 1 ? "1 model" : `${others.count} models`}
            value={formatTokens(rest.tokens)}
            sub={formatShare(rest.share)}
          >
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
