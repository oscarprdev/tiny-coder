import { CircleCheck } from "lucide-react";
import type { SkillUse } from "../../lib/turns";
import { Spinner } from "../ui/Spinner";
import { StatusMark } from "../ui/StatusMark";

/** A card per skill the agent used on a request. `live`: the turn is running. */
export function SkillCards({ skills, live }: { skills: SkillUse[]; live: boolean }) {
  return (
    <div className={`agent-cards skill-cards${live ? " is-live" : ""}`} role="group" aria-label="Skills">
      {skills.map(({ name, state }) => (
        <div key={name} className="agent-card skill-card" title={`/${name}`}>
          {state === "loaded" ? (
            // The same tick as a sub-agent that succeeded (`AgentIcon`).
            <span className="agent-icon is-done">
              <CircleCheck size={16} />
            </span>
          ) : (
            <span className="agent-icon">
              {state === "failed" ? <StatusMark tone="bad" /> : live ? <Spinner size={16} /> : <StatusMark tone="none" />}
            </span>
          )}
          <span className="agent-card-title">/{name}</span>
          <span className="agent-card-status">{statusText(state, live)}</span>
        </div>
      ))}
    </div>
  );
}

function statusText(state: SkillUse["state"], live: boolean): string {
  if (state === "loaded") return "Skill loaded";
  if (state === "failed") return "Skill failed";
  return live ? "Loading skill" : "Not finished";
}
