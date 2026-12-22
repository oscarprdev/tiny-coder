import { Check, GitCommitHorizontal } from "lucide-react";
import { useCopy } from "../chat/CopyButton";
import { useTooltip } from "../ui/Tooltip";
import { shortSha } from "./CommitDialog";

/** A commit's short id; a click copies the whole one and shows a tick for a moment. */
export function CommitSha({ sha }: { sha: string }) {
  const { copied, copy } = useCopy(sha);
  const label = copied ? "Copied" : "Copy commit SHA";
  const { handlers, tooltip } = useTooltip(label);
  return (
    <>
      <button type="button" className="commit-sha" aria-label={`${label} ${shortSha(sha)}`} {...handlers} onClick={copy}>
        {copied ? <Check size={14} /> : <GitCommitHorizontal size={14} />}
        <code>{shortSha(sha)}</code>
      </button>
      {tooltip}
    </>
  );
}
