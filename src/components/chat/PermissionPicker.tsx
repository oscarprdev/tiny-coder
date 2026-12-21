import { useState } from "react";
import { PERMISSIONS, permissionName } from "../../lib/permission";
import type { Permission } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";

/** The composer's permission button and its dropdown. Per thread, like the effort. */
export function PermissionPicker() {
  const thread = useActiveThread();
  const lastPermission = useUi((s) => s.lastPermission);
  const lastModel = useUi((s) => s.lastModel);
  const touchPermission = useUi((s) => s.touchPermission);
  const fullAccessAck = useUi((s) => s.fullAccessAck);
  const acknowledgeFullAccess = useUi((s) => s.acknowledgeFullAccess);
  const setThreadPermission = useWorkspace((s) => s.setThreadPermission);
  const menu = useMenuAnchor();
  const [confirming, setConfirming] = useState(false);

  const current = thread?.permission ?? lastPermission;
  const model = thread?.model ?? lastModel;
  // Grok has its own allow/deny flags and ignores this setting.
  const disabled = useAi((s) => s.models.find((m) => m.id === model)?.provider === "grok");
  const tip = useTooltip("Grok ignores permissions");

  const apply = (id: Permission) => {
    touchPermission(id);
    if (thread) void setThreadPermission(thread.id, id);
  };

  const pick = (id: Permission) => {
    menu.close();
    if (id === "full" && !fullAccessAck) setConfirming(true);
    else apply(id);
  };

  return (
    <>
      {/* A disabled button swallows pointer events, so the tooltip hangs on a wrapper. */}
      <span className="composer-effort" {...(disabled ? tip.handlers : {})}>
        <button
          type="button"
          className={`composer-effort model-trigger${menu.anchor ? " is-open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menu.anchor !== null}
          disabled={disabled}
          onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
        >
          {permissionName(current)}
        </button>
      </span>
      {disabled && tip.tooltip}
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={208} className="chat-menu" onClose={menu.close}>
          {PERMISSIONS.map((p) => (
            <MenuItem key={p.id} label={p.name} checked={p.id === current} onSelect={() => pick(p.id)} />
          ))}
        </Menu>
      )}
      {confirming && (
        <ConfirmDialog
          title="Allow full access?"
          body="The agent will run any command and edit any file without asking, including git commit and push. Review what it does."
          confirmLabel="Allow"
          danger
          onConfirm={() => {
            acknowledgeFullAccess();
            apply("full");
            setConfirming(false);
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
