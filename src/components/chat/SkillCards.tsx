import { BookOpen, CircleSlash, TriangleAlert } from "lucide-react";
import type { SkillUse } from "../../lib/turns";
import { Spinner } from "../ui/Spinner";

/** A small card per skill the agent used on a request. `live`: the turn is running. */
export function SkillCards({ skills, live }: { skills: SkillUse[]; live: boolean }) {
  return (
    <div className={`skill-cards${live ? " is-live" : ""}`} role="group" aria-label="Skills">
      {skills.map(({ name, state }) => {
        // Only the icon tells the state, so it is also said in words.
        const label = `/${name}: ${statusText(state, live)}`;
        return (
          <span key={name} className="skill-card" role="img" aria-label={label} title={label}>
            {state === "loaded" ? (
              <BookOpen size={14} className="skill-card-icon" />
            ) : state === "failed" ? (
              <span className="agent-icon is-failed">
                <TriangleAlert size={14} />
              </span>
            ) : live ? (
              <Spinner size={14} />
            ) : (
              <CircleSlash size={14} className="text-3" />
            )}
            <span className="truncate">/{name}</span>
          </span>
        );
      })}
    </div>
  );
}

function statusText(state: SkillUse["state"], live: boolean): string {
  if (state === "loaded") return "Skill loaded";
  if (state === "failed") return "Skill failed";
  return live ? "Loading skill" : "Not finished";
}
