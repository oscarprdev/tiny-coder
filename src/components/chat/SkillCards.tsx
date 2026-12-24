import { use, useContext } from "react";
import { BookOpen, CirclePause, CircleSlash, TriangleAlert } from "lucide-react";
import { DEFAULT_MODEL } from "../../lib/models";
import type { SkillUse } from "../../lib/turns";
import { ChatPreview, useSkillPreview } from "../../store/skillPreview";
import { Spinner } from "../ui/Spinner";
import { RunPaused } from "./runPaused";

/** A small card per skill the agent used on a request; a click shows what is in it. `live`: the turn is running. */
export function SkillCards({ skills, live }: { skills: SkillUse[]; live: boolean }) {
  // Only the action: what is open is the composer's to render, so no turn renders again for it.
  const shared = useSkillPreview((s) => s.toggle);
  const toggle = use(ChatPreview)?.toggle ?? shared;
  const paused = useContext(RunPaused);
  return (
    <div className={`skill-cards${live ? " is-live" : ""}`} role="group" aria-label="Skills">
      {skills.map(({ name, model, state }) => {
        // Only the icon tells the state, so it is also said in words.
        const label = `/${name}: ${paused && state === "loading" ? "Paused" : statusText(state, live)}`;
        return (
          <button
            key={name}
            type="button"
            className="skill-card"
            aria-haspopup="dialog"
            aria-label={label}
            title={label}
            // The composer keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggle(name, model ?? DEFAULT_MODEL, "card")}
          >
            {state === "loaded" ? (
              <BookOpen size={14} className="skill-card-icon" />
            ) : state === "failed" ? (
              <span className="agent-icon is-failed">
                <TriangleAlert size={14} />
              </span>
            ) : paused ? (
              <CirclePause size={14} className="text-3" />
            ) : live ? (
              <Spinner size={14} />
            ) : (
              <CircleSlash size={14} className="text-3" />
            )}
            <span className="truncate">/{name}</span>
          </button>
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
