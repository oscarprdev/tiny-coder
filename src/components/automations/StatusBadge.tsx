import { useRef } from "react";
import { ChevronDown, Clock, Pencil } from "lucide-react";
import type { Permission } from "../../lib/types";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";
import { StatusMark, type Status } from "../ui/StatusMark";
import { useTooltip } from "../ui/Tooltip";
import { Picker, PickerRows } from "./Picker";

export const DRAFT = { tone: "none", label: "Draft", icon: Pencil } satisfies Status;
export const READY = { tone: "good", label: "Ready", icon: Clock } satisfies Status;

interface StatusProps {
  /** A draft, as Rust calls it. */
  paused: boolean;
  /** What a run would have, which Ready asks about when it is Full access. */
  permission: Permission;
  onChange: (paused: boolean) => void;
  busy?: boolean;
}

/** What the pill and the composer's button share: what shows of the status, and the menu that changes it. */
function useStatus({ paused, permission, onChange }: StatusProps) {
  const gate = useFullAccessGate();

  const rows = (close: () => void) => {
    const pick = (next: boolean) => () => {
      close();
      if (next === paused) return;
      if (next) onChange(true);
      else gate.ask(permission, () => onChange(false));
    };
    return (
      <>
        <MenuItem label={DRAFT.label} checked={paused} onSelect={pick(true)} />
        <MenuItem label={READY.label} checked={!paused} onSelect={pick(false)} />
      </>
    );
  };

  return {
    ...(paused ? DRAFT : READY),
    tip: paused ? "Draft: not scheduled" : "Ready: runs on schedule",
    rows,
    dialog: gate.dialog,
  };
}

/** Draft or Ready, as the pull request's state badge, which opens the other. */
export function StatusBadge(props: StatusProps) {
  const { busy = false } = props;
  const { tone, label, icon, tip, rows, dialog } = useStatus(props);
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const { handlers, tooltip } = useTooltip(tip);

  const close = () => {
    menu.close();
    button.current?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`status-chip status-badge is-${tone}`}
        aria-label={`Status: ${label}`}
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        {...handlers}
        onClick={(e) => {
          if (menu.anchor) menu.close();
          else if (!busy) menu.openAt(e);
        }}
      >
        <StatusMark tone={tone} icon={icon} running={busy} size={15} />
        <span>{label}</span>
        <ChevronDown size={11} />
      </button>
      {tooltip}
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={160} className="chat-menu" onClose={close}>
          <PickerRows onClose={close}>{rows(close)}</PickerRows>
        </Menu>
      )}
      {dialog}
    </>
  );
}

/** The same in the composer's bar, as quiet as the buttons beside it: only the status' icon. */
export function StatusButton(props: StatusProps) {
  const { busy = false } = props;
  const { label, icon: Icon, tip, rows, dialog } = useStatus(props);
  return (
    <>
      <Picker
        label={`Status: ${label}`}
        tip={tip}
        busy={busy}
        className="icon-btn icon-btn-md"
        width={160}
        icon={busy ? <Spinner size={14} /> : <Icon size={14} />}
      >
        {rows}
      </Picker>
      {dialog}
    </>
  );
}
