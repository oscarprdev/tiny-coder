import type { CSSProperties } from "react";
import { typeHue } from "../../lib/agentType";

/** A sub-agent's type, in a colour of its own. */
export function AgentTypeBadge({ type }: { type: string }) {
  return (
    <span className="agent-type truncate" style={{ "--type-hue": typeHue(type) } as CSSProperties} title={type}>
      {type}
    </span>
  );
}
