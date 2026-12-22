// The subscription's current usage: the Current tab of Settings > Usage and, compact, /usage.
import { useEffect, useState } from "react";
import type { PlanLimit, PlanUsage } from "../../lib/types";
import { formatPercent, formatReset, modelLabel } from "../../lib/usage";
import { useAi } from "../../store/ai";
import { usePlanUsage } from "../../store/planUsage";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Spinner } from "../ui/Spinner";
import { HalfRing, modelColor, partStyle, providerColor, Row, ShareBar, staggerStyle, useReveal } from "./UsageChart";

/** `compact` is only the limit bars: no chart, per model rows or notes about them. */
export function PlanView({ compact = false }: { compact?: boolean }) {
  const usage = usePlanUsage((s) => s.usage);
  const failed = usePlanUsage((s) => s.failed);
  const load = usePlanUsage((s) => s.load);
  const grok = useAi((s) => s.grokStatus?.state === "connected");

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      {usage ? (
        <>
          <Plan usage={usage} compact={compact} />
          {failed && <p className="usage-note">Couldn't refresh</p>}
        </>
      ) : failed ? (
        <p className="usage-note">Usage unavailable</p>
      ) : (
        <p className="usage-note">
          <Spinner /> Loading usage
        </p>
      )}
      {!compact && grok && <p className="usage-note">Grok reports no plan limits.</p>}
    </>
  );
}

/** Mounts once there is something to show, which is when the reveal plays. */
function Plan({ usage, compact }: { usage: PlanUsage; compact: boolean }) {
  const reveal = useReveal();
  const weekly = usage.limits.find((l) => l.kind === "weekly");
  const models = [...usage.models]
    .sort((a, b) => b.share - a.share)
    .map((m, rank) => ({ ...m, name: modelLabel(m.model), color: modelColor("claude", rank) }));
  const total = models.reduce((n, m) => n + m.share, 0);

  return (
    <div className={`usage${compact ? " is-compact" : ""}${reveal}`}>
      {!compact && weekly && total > 0 && (
        <>
          <div className="usage-chart">
            <HalfRing
              parts={models.map((m) => ({
                name: m.name,
                value: formatPercent(m.share),
                share: m.share / total,
                color: m.color,
                provider: "claude",
              }))}
            />
            <div className="usage-total">
              <strong>{formatPercent(weekly.percent)}</strong>
              <span className="text-3">of this week</span>
            </div>
          </div>
          <p className="usage-note">Model split: Claude Code on this Mac.</p>
        </>
      )}

      {usage.limits.length > 0 ? (
        <Limits limits={usage.limits} />
      ) : (
        <p className="usage-note">No plan limits on this account.</p>
      )}

      {!compact && models.length > 0 && (
        <ul className="usage-list">
          {models.map((m, i) => (
            <li key={m.model} data-provider="claude" style={partStyle(m.color)}>
              <Row name={m.name} detail="Claude Code" value={formatPercent(m.share)}>
                <span className="usage-icon" style={partStyle(providerColor("claude"))}>
                  <ProviderIcon provider="claude" size={18} />
                </span>
              </Row>
              <ShareBar share={m.share / 100} index={usage.limits.length + i} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function limitLabel({ kind, model }: PlanLimit): string {
  if (kind === "session") return "Current session";
  return model ? `This week · ${model}` : "This week";
}

/** Where a limit's colour warns. */
const level = (percent: number) => (percent >= 90 ? "high" : percent >= 75 ? "near" : undefined);

/** The time, read again twice a minute so a countdown on screen stays true. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Limits({ limits }: { limits: PlanLimit[] }) {
  const now = useNow();
  return (
    <ul className="limit-list">
      {limits.map((limit, i) => {
        const reset = formatReset(limit.resetsAt, now);
        return (
          <li key={`${limit.kind}:${limit.model}`}>
            <div className="limit-head">
              <span className="truncate">{limitLabel(limit)}</span>
              {reset && <span className="limit-reset">{reset}</span>}
              <span>{formatPercent(limit.percent)}</span>
            </div>
            <div className="limit-bar" data-level={level(limit.percent)} style={staggerStyle(i)} aria-hidden>
              <i style={{ width: `${limit.percent}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
