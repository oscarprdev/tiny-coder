import { useState } from "react";
import { PERMISSIONS, permissionName } from "../../lib/permission";
import { providerOf, PROVIDERS } from "../../lib/providers";
import type { Permission, Provider } from "../../lib/types";
import { useModelFor } from "../../store/models";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";

/** The level that works: one picked for another provider, which this one doesn't have, works as Edit. */
export function permissionFor(chosen: Permission, provider: Provider): Permission {
  const { permissions } = PROVIDERS[provider];
  return permissions.length === 0 || permissions.includes(chosen) ? chosen : "edit";
}

interface PermissionItemsProps {
  provider: Provider;
  current: Permission;
  onPick: (id: Permission) => void;
}

/** The rows of a permission menu, whoever holds the choice. */
export function PermissionItems({ provider, current, onPick }: PermissionItemsProps) {
  const { permissions } = PROVIDERS[provider];
  return PERMISSIONS.filter((p) => permissions.includes(p.id)).map((p) => (
    <MenuItem key={p.id} label={p.name} checked={p.id === current} onSelect={() => onPick(p.id)} />
  ));
}

/** The words of the question before Full access runs for the first time. */
export const FULL_ACCESS = {
  title: "Allow full access?",
  body: "The agent will run any command and edit any file without asking, including git commit and push. Review what it does.",
  confirm: "Allow",
};

/**
 * Asks before something lets Full access run for the first time: picking it, or scheduling what has
 * it. `dialog` is the question.
 */
export function useFullAccessGate() {
  const fullAccessAck = useUi((s) => s.fullAccessAck);
  const acknowledgeFullAccess = useUi((s) => s.acknowledgeFullAccess);
  const [pending, setPending] = useState<(() => void) | null>(null);

  return {
    ask: (permission: Permission, apply: () => void) => {
      if (permission === "full" && !fullAccessAck) setPending(() => apply);
      else apply();
    },
    dialog: pending && (
      <ConfirmDialog
        title={FULL_ACCESS.title}
        body={FULL_ACCESS.body}
        confirmLabel={FULL_ACCESS.confirm}
        danger
        onConfirm={() => {
          acknowledgeFullAccess();
          pending();
          setPending(null);
        }}
        onClose={() => setPending(null)}
      />
    ),
  };
}

/** `useFullAccessGate` for a permission picker. */
export function useFullAccessAsk(apply: (id: Permission) => void) {
  const { ask, dialog } = useFullAccessGate();
  return { pick: (id: Permission) => ask(id, () => apply(id)), dialog };
}

/** The composer's permission button and its dropdown. Per thread, like the effort. */
export function PermissionPicker() {
  const thread = useActiveThread();
  const lastPermission = useUi((s) => s.lastPermission);
  const touchPermission = useUi((s) => s.touchPermission);
  const setThreadPermission = useWorkspace((s) => s.setThreadPermission);
  const menu = useMenuAnchor();

  const provider = providerOf(useModelFor(thread));
  const { name, permissions } = PROVIDERS[provider];
  const disabled = permissions.length === 0;
  const current = permissionFor(thread?.permission ?? lastPermission, provider);
  const tip = useTooltip(`${name} ignores permissions`);

  const full = useFullAccessAsk((id) => {
    touchPermission(id);
    if (thread) void setThreadPermission(thread.id, id);
  });

  const pick = (id: Permission) => {
    menu.close();
    full.pick(id);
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
          <PermissionItems provider={provider} current={current} onPick={pick} />
        </Menu>
      )}
      {full.dialog}
    </>
  );
}
