import { useRef } from "react";
import { ChevronDown, GitPullRequest, GitPullRequestDraft } from "lucide-react";
import type { Permission } from "../../lib/types";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { Menu, MenuItem, useMenuAnchor } from "../ui/Menu";
import { PullRequestIcon } from "../ui/PullRequestIcon";
import { StatusMark, type Status } from "../ui/StatusMark";
import { useTooltip } from "../ui/Tooltip";
import { PickerRows } from "./Picker";

const DRAFT: Status = { tone: "none", label: "Draft", icon: GitPullRequestDraft };
const READY: Status = { tone: "good", label: "Ready", icon: GitPullRequest };

interface StatusBadgeProps {
  /** A draft, as Rust calls it. */
  paused: boolean;
  /** What a run would have, which Ready asks about when it is Full access. */
  permission: Permission;
  onChange: (paused: boolean) => void;
  busy?: boolean;
}

/** Draft or Ready, as the pull request's state badge, which opens the other. */
export function StatusBadge({ paused, permission, onChange, busy = false }: StatusBadgeProps) {
  const menu = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const gate = useFullAccessGate();
  const { tone, label, icon } = paused ? DRAFT : READY;
  const tip = useTooltip(paused ? "Draft: not scheduled" : "Ready: runs on schedule");

  const close = () => {
    menu.close();
    button.current?.focus();
  };
  const pick = (next: boolean) => () => {
    close();
    if (next === paused) return;
    if (next) onChange(true);
    else gate.ask(permission, () => onChange(false));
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
        {...tip.handlers}
        onClick={(e) => {
          if (menu.anchor) menu.close();
          else if (!busy) menu.openAt(e);
        }}
      >
        <StatusMark tone={tone} icon={icon} running={busy} size={18} />
        <span className="status-badge-label">{label}</span>
        <ChevronDown size={13} />
      </button>
      {tip.tooltip}
      {menu.anchor && (
        <Menu anchor={menu.anchor} width={160} className="chat-menu" onClose={close}>
          <PickerRows onClose={close}>
            <MenuItem icon={<PullRequestIcon state="draft" />} label={DRAFT.label} checked={paused} onSelect={pick(true)} />
            <MenuItem icon={<PullRequestIcon state="open" />} label={READY.label} checked={!paused} onSelect={pick(false)} />
          </PickerRows>
        </Menu>
      )}
      {gate.dialog}
    </>
  );
}
