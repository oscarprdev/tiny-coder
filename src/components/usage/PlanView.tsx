// The subscriptions' current usage: the Current tab of Settings > Usage and, compact, /usage.
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import type { PlanLimit, PlanUsage, Provider } from "../../lib/types";
import { formatPercent, formatReset, modelLabel } from "../../lib/usage";
import { planLabel, useAi } from "../../store/ai";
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

/** The providers whose CLI tells the plan's limits. */
const WITH_LIMITS = PROVIDER_IDS.filter((id) => PROVIDERS[id].planLimits);
const EITHER = new Intl.ListFormat("en", { type: "disjunction" }).format(WITH_LIMITS.map((id) => PROVIDERS[id].name));

/**
 * This week's split by model of the providers that tell it, as a ring on top and a row per
 * model at the bottom. Between them, the limits of every connected provider, each under its
 * name. `compact` is only the limit bars.
 */
export function PlanView({ compact = false }: { compact?: boolean }) {
  const providers = useAi((s) => s.providers);
  const refresh = useAi((s) => s.refresh);
  // One may have signed in since it was looked at. Before the first paint, which would say that none has.
  useLayoutEffect(() => {
    const { providers } = useAi.getState();
    for (const id of WITH_LIMITS) if (providers[id].status?.state !== "connected") void refresh(id);
  }, [refresh]);

  const connected = PROVIDER_IDS.filter((id) => providers[id].status?.state === "connected");
  const plans = connected.filter((id) => PROVIDERS[id].planLimits);
  const asking = WITH_LIMITS.some((id) => providers[id].checking);
  const splits = compact ? [] : plans.filter((id) => PROVIDERS[id].planSplit);
  const ProviderPlan = compact ? CompactPlan : FullPlan;

  return (
    <>
      {splits.map((id) => (
        <SplitRing key={id} provider={id} />
      ))}
      {plans.map((id) => (
        <ProviderPlan key={id} provider={id} />
      ))}
      {plans.length === 0 &&
        (!asking ? (
          <p className="usage-note">{`Connect ${EITHER} to see your plan's limits.`}</p>
        ) : compact ? (
          <LoadingNote />
        ) : (
          <PlanSkeleton />
        ))}
      {!compact &&
        connected
          .filter((id) => !PROVIDERS[id].planLimits)
          .map((id) => (
            <p key={id} className="usage-note">
              {PROVIDERS[id].name} reports no plan limits.
            </p>
          ))}
      {splits.map((id) => (
        <SplitRows key={id} provider={id} />
      ))}
    </>
  );
}

/** What is known of a provider's limits, read again if that is old. */
function usePlan(provider: Provider) {
  const load = usePlanUsage((s) => s.load);
  useEffect(() => {
    void load(provider);
  }, [load, provider]);
  return usePlanUsage((s) => s.plans[provider]);
}

function CompactPlan({ provider }: { provider: Provider }) {
  const { usage, failed } = usePlan(provider);
  return (
    <PlanSection provider={provider} usage={usage}>
      {usage ? (
        <Plan usage={usage} compact />
      ) : failed ? (
        <p className="usage-note">Usage unavailable</p>
      ) : (
        <LoadingNote />
      )}
      {usage && failed && <p className="usage-note">Couldn't refresh</p>}
    </PlanSection>
  );
}

function FullPlan({ provider }: { provider: Provider }) {
  const { usage, failed } = usePlan(provider);
  const load = usePlanUsage((s) => s.load);
  return (
    <PlanSection provider={provider} usage={usage}>
      {failed && (
        <ReadError
          message={usage ? "Couldn't refresh your plan's usage" : "Couldn't read your plan's usage"}
          onRetry={() => void load(provider)}
        />
      )}
      {usage ? <Plan usage={usage} /> : !failed && <PlanSkeleton />}
    </PlanSection>
  );
}

/** Whose limits these are, and with which plan. */
function PlanSection({ provider, usage, children }: { provider: Provider; usage: PlanUsage | null; children: ReactNode }) {
  const plan = planLabel(usage?.plan ?? null);
  return (
    <section className="plan" style={{ "--plan-color": providerColor(provider) } as CSSProperties}>
      <h3 className="plan-head">
        <ProviderIcon provider={provider} size={14} />
        {PROVIDERS[provider].name}
        {plan && <span className="connection-tag">{plan}</span>}
      </h3>
      {children}
    </section>
  );
}

const LoadingNote = () => (
  <p className="usage-note">
    <Spinner /> Loading usage
  </p>
);

/** Mounts once there is something to show, which is when the reveal plays. */
function Plan({ usage, compact = false }: { usage: PlanUsage; compact?: boolean }) {
  const reveal = useReveal();
  return (
    <div className={`usage${compact ? " is-compact" : ""}${reveal}`}>
      {usage.limits.length > 0 ? (
        <Limits limits={usage.limits} />
      ) : (
        <p className="usage-note">No plan limits on this account.</p>
      )}
    </div>
  );
}

const hasSplit = (usage: PlanUsage) => usage.models.some((m) => m.share > 0);

/** This week's models, biggest first, each with its name and colour. */
const splitModels = (provider: Provider, usage: PlanUsage) =>
  [...usage.models]
    .sort((a, b) => b.share - a.share)
    .map((m, rank) => ({ ...m, name: modelLabel(m.model), color: modelColor(provider, rank) }));

/** This week by model as a ring, above every provider's limits. A failed read is told by those. */
function SplitRing({ provider }: { provider: Provider }) {
  const { usage, failed } = usePlan(provider);
  if (usage) return hasSplit(usage) ? <RingChart provider={provider} usage={usage} /> : null;
  if (failed) return null;
  return (
    <section className="plan">
      <Loading label="Loading this week by model" className="usage">
        <RingSkeleton />
      </Loading>
    </section>
  );
}

/** The ring's models in text, below every provider's limits. */
function SplitRows({ provider }: { provider: Provider }) {
  const { usage } = usePlan(provider);
  return usage && hasSplit(usage) ? <ModelRows provider={provider} usage={usage} /> : null;
}

function RingChart({ provider, usage }: { provider: Provider; usage: PlanUsage }) {
  const reveal = useReveal();
  const models = splitModels(provider, usage);
  const total = models.reduce((n, m) => n + m.share, 0);

  return (
    <section className="plan">
      <div className={`usage${reveal}`}>
        <div className="usage-chart">
          <HalfRing
            parts={models.map((m) => ({
              name: m.name,
              value: formatPercent(m.share),
              share: m.share / total,
              color: m.color,
              provider,
            }))}
          />
          <div className="usage-total">
            <strong>{formatPercent(models[0]!.share)}</strong>
            <span className="text-2">{models[0]!.name}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function ModelRows({ provider, usage }: { provider: Provider; usage: PlanUsage }) {
  const reveal = useReveal();
  return (
    <section className="plan">
      <div className={`usage${reveal}`}>
        <ul className="usage-list">
          {splitModels(provider, usage).map((m, i) => (
            <li key={m.model} data-provider={provider} style={partStyle(m.color)}>
              <Row name={m.name} detail={PROVIDERS[provider].name} value={formatPercent(m.share)}>
                <span className="usage-icon" style={partStyle(providerColor(provider))}>
                  <ProviderIcon provider={provider} size={18} />
                </span>
              </Row>
              <ShareBar share={m.share / 100} index={i} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const SESSION = "Current session";
const WEEK = "This week";

function limitLabel({ kind, model }: PlanLimit): string {
  if (kind === "session") return SESSION;
  if (typeof kind === "object") return `${kind.days}-day limit`;
  return model ? `${WEEK} · ${model}` : WEEK;
}

/** The two limits plans usually have. */
function PlanSkeleton() {
  return (
    <Loading label="Loading usage" className="usage">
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
          <li key={i}>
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
