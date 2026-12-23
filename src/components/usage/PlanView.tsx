// The subscription's current usage: the Current tab of Settings > Usage and, compact, /usage.
import { useEffect, useState } from "react";
import { PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import type { PlanLimit, PlanUsage } from "../../lib/types";
import { formatPercent, formatReset, modelLabel } from "../../lib/usage";
import { useAi } from "../../store/ai";
import { usePlanUsage } from "../../store/planUsage";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ReadError } from "../ui/ReadError";
import { Loading, Skeleton } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import {
  HalfRing,
  modelColor,
  partStyle,
  providerColor,
  RingSkeleton,
  Row,
  ShareBar,
  staggerStyle,
  useReveal,
} from "./UsageChart";

/** Whose limits these are: only one provider tells them. */
const PROVIDER = PROVIDER_IDS.find((id) => PROVIDERS[id].planLimits)!;

/** `compact` is only the limit bars: no chart, per model rows or notes about them. */
export function PlanView({ compact = false }: { compact?: boolean }) {
  const load = usePlanUsage((s) => s.load);

  useEffect(() => {
    void load();
  }, [load]);

  return compact ? <CompactPlan /> : <FullPlan />;
}

function CompactPlan() {
  const usage = usePlanUsage((s) => s.usage);
  const failed = usePlanUsage((s) => s.failed);

  if (usage) {
    return (
      <>
        <Plan usage={usage} compact />
        {failed && <p className="usage-note">Couldn't refresh</p>}
      </>
    );
  }
  return (
    <p className="usage-note">
      {failed ? (
        "Usage unavailable"
      ) : (
        <>
          <Spinner /> Loading usage
        </>
      )}
    </p>
  );
}

function FullPlan() {
  const usage = usePlanUsage((s) => s.usage);
  const failed = usePlanUsage((s) => s.failed);
  const load = usePlanUsage((s) => s.load);
  const providers = useAi((s) => s.providers);
  const without = PROVIDER_IDS.filter((id) => !PROVIDERS[id].planLimits && providers[id].status?.state === "connected");

  return (
    <>
      {failed && (
        <ReadError
          message={usage ? "Couldn't refresh your plan's usage" : "Couldn't read your plan's usage"}
          onRetry={() => void load()}
        />
      )}
      {usage ? <Plan usage={usage} /> : !failed && <PlanSkeleton />}
      {without.map((id) => (
        <p key={id} className="usage-note">
          {PROVIDERS[id].name} reports no plan limits.
        </p>
      ))}
    </>
  );
}

/** Mounts once there is something to show, which is when the reveal plays. */
function Plan({ usage, compact = false }: { usage: PlanUsage; compact?: boolean }) {
  const reveal = useReveal();
  const weekly = usage.limits.find((l) => l.kind === "weekly");
  const models = [...usage.models]
    .sort((a, b) => b.share - a.share)
    .map((m, rank) => ({ ...m, name: modelLabel(m.model), color: modelColor(PROVIDER, rank) }));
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
                provider: PROVIDER,
              }))}
            />
            <div className="usage-total">
              <strong>{formatPercent(weekly.percent)}</strong>
              <span className="text-2">of this week</span>
            </div>
          </div>
          <p className="usage-note">{SPLIT_NOTE}</p>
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
            <li key={m.model} data-provider={PROVIDER} style={partStyle(m.color)}>
              <Row name={m.name} detail={PROVIDERS[PROVIDER].name} value={formatPercent(m.share)}>
                <span className="usage-icon" style={partStyle(providerColor(PROVIDER))}>
                  <ProviderIcon provider={PROVIDER} size={18} />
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

const SESSION = "Current session";
const WEEK = "This week";
const SPLIT_NOTE = `Model split: ${PROVIDERS[PROVIDER].name} on this Mac.`;

function limitLabel({ kind, model }: PlanLimit): string {
  if (kind === "session") return SESSION;
  return model ? `${WEEK} · ${model}` : WEEK;
}

/** The ring, and the two limits a plan always has. */
function PlanSkeleton() {
  return (
    <Loading label="Loading usage" className="usage">
      <RingSkeleton />
      <p className="usage-note">{SPLIT_NOTE}</p>
      <div className="limit-list">
        {[SESSION, WEEK].map((label) => (
          <div key={label}>
            <div className="limit-head">
              <span>{label}</span>
              <Skeleton width={28} />
            </div>
            <div className="limit-bar" />
          </div>
        ))}
      </div>
    </Loading>
  );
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
