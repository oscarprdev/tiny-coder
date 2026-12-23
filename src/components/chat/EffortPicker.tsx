import { EFFORTS, effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import type { ModelInfo } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useModelFor } from "../../store/models";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";

/** How many dashes the ring has per level; `max` is a full ring and `ultra` has a core too. */
const DASHES: Record<string, number> = { low: 4, medium: 6, high: 8, xhigh: 12 };
const RADIUS = 6.5;

/** A ring that fills in as the effort goes up. */
function EffortIcon({ level }: { level: string }) {
  const dashes = DASHES[level];
  const segment = (2 * Math.PI * RADIUS) / (dashes ?? 1);
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle
        cx={8}
        cy={8}
        r={RADIUS}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeDasharray={dashes ? `${segment * 0.55} ${segment * 0.45}` : undefined}
        transform="rotate(-90 8 8)"
      />
      {level === "ultra" && <circle cx={8} cy={8} r={3} fill="currentColor" />}
    </svg>
  );
}

/**
 * The levels a model takes. Unknown (`null`) offers every level but the one few models take; an
 * empty list (Cursor's, some Claude models) offers none.
 */
export function effortLevels(model: ModelInfo | undefined) {
  const taken = model?.efforts;
  return EFFORTS.filter((e) => (taken ? taken.includes(e.id) : e.id !== "ultra"));
}

interface EffortItemsProps {
  model: ModelInfo | undefined;
  current: string;
  onPick: (id: string) => void;
}

/** The rows of an effort menu, whoever holds the choice. */
export function EffortItems({ model, current, onPick }: EffortItemsProps) {
  return effortLevels(model).map((e) => (
    <MenuItem key={e.id} icon={<EffortIcon level={e.id} />} label={e.name} checked={e.id === current} onSelect={() => onPick(e.id)} />
  ));
}

/** The composer's effort button and its dropdown. Per thread, like the model. */
export function EffortPicker() {
  const thread = useActiveThread();
  const lastEffort = useUi((s) => s.lastEffort);
  const touchEffort = useUi((s) => s.touchEffort);
  const setThreadEffort = useWorkspace((s) => s.setThreadEffort);
  const menu = useMenuAnchor();

  const modelId = useModelFor(thread);
  const model = useAi((s) => s.models.find((m) => m.id === modelId));
  // What the turn will run with, which for some models is not what was picked elsewhere.
  const current = effortFor(thread?.effort ?? lastEffort, model);

  const pick = (id: string) => {
    menu.close();
    touchEffort(id);
    if (thread) void setThreadEffort(thread.id, id);
  };

  if (effortLevels(model).length === 0) return null;

  return (
    <>
      <button
        type="button"
        className={`composer-effort model-trigger${menu.anchor ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        {effortName(current)}
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={188} className="chat-menu" onClose={menu.close}>
          <EffortItems model={model} current={current} onPick={pick} />
        </Menu>
      )}
    </>
  );
}
