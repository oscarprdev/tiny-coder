import { Check, ChevronDown } from "lucide-react";
import { EFFORTS, effortName } from "../../lib/effort";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";

/** The composer's effort button and its dropdown. Per thread, like the model. */
export function EffortPicker() {
  const thread = useActiveThread();
  const lastEffort = useUi((s) => s.lastEffort);
  const touchEffort = useUi((s) => s.touchEffort);
  const setThreadEffort = useWorkspace((s) => s.setThreadEffort);
  const menu = useMenuAnchor();

  const current = thread?.effort ?? lastEffort;

  const pick = (id: string) => {
    menu.close();
    touchEffort(id);
    if (thread) void setThreadEffort(thread.id, id);
  };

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
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={160} onClose={menu.close}>
          {EFFORTS.map((e) => (
            <MenuItem
              key={e.id}
              label={e.name}
              hint={e.id === current ? <Check size={14} className="text-2" /> : undefined}
              checked={e.id === current}
              onSelect={() => pick(e.id)}
            />
          ))}
        </Menu>
      )}
    </>
  );
}
