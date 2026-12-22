import type { JobStatus, PipelineGroup, PipelineJob } from "./types";

export const jobsOf = (groups: PipelineGroup[]): PipelineJob[] => groups.flatMap((group) => group.stages.flat());

/** Several jobs in one status: what needs a look first, then what is still going. */
export function overall(jobs: PipelineJob[]): JobStatus {
  const has = (status: JobStatus) => jobs.some((job) => job.status === status);
  if (has("failed")) return "failed";
  if (has("running") || (has("queued") && has("passed"))) return "running";
  return (["queued", "manual", "cancelled", "passed"] as const).find(has) ?? "skipped";
}

/**
 * How long the jobs ran, in ms, counting once what ran at the same time. The time between them is
 * left out: a job run again hours later would count them. Null until they are all over.
 */
export function workTime(jobs: PipelineJob[]): number | null {
  if (jobs.some((job) => job.status === "queued" || job.status === "running")) return null;
  const spans = jobs
    .flatMap(({ status, startedAt, completedAt }) =>
      status !== "skipped" && startedAt && completedAt ? [{ from: Date.parse(startedAt), to: Date.parse(completedAt) }] : [],
    )
    .sort((a, b) => a.from - b.from);
  let total = 0;
  let end = 0;
  for (const { from, to } of spans) {
    total += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return total > 0 ? total : null;
}

/** Its run is not over, so it can be stopped and not run again. Other checks have no run. */
export const isActive = ({ runId, canRerun }: PipelineGroup) => runId !== null && !canRerun;

/** "CI #42". */
export const groupLabel = ({ name, number }: PipelineGroup) => (number === null ? name : `${name} #${number}`);
