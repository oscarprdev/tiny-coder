// What the pages of Settings are made of.
import { type ReactNode, useId, useRef, useState } from "react";
import { Copy, RefreshCw, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import type { ProviderState } from "../../lib/types";
import { fadeClasses } from "../../lib/scrollFade";
import { useScrollFades } from "../../lib/useScrollFade";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { type Brand, BrandMark } from "../ui/BrandMark";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { Loading, Skeleton } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import { type Status, StatusMark } from "../ui/StatusMark";
import { Switch } from "../ui/Switch";
import { useTooltip } from "../ui/Tooltip";

interface SettingsPageProps {
  title: string;
  /** What the page is for, in a sentence. */
  lead?: ReactNode;
  children: ReactNode;
}

/** A page. Its title stays in sight while the rest scrolls. */
export function SettingsPage({ title, lead, children }: SettingsPageProps) {
  return (
    <section className="settings-section">
      <h2>{title}</h2>
      {lead && <p className="settings-lead">{lead}</p>}
      {children}
    </section>
  );
}

interface SettingsPanelProps {
  title: string;
  children: ReactNode;
}

/** A titled part of a page. */
export function SettingsPanel({ title, children }: SettingsPanelProps) {
  return (
    <div className="settings-panel">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

/** The card around a list of `SettingRow`s and `SettingSwitch`es. */
export function SettingList({ children }: { children: ReactNode }) {
  return <div className="setting-list">{children}</div>;
}

interface SettingTextProps {
  label: string;
  /** Under the label: what the setting is for, or what went wrong with it. */
  hint?: ReactNode;
}

/** The start of a row. The id is the hint's, for the control to point at. */
function SettingText({ label, hint, id, labelId, inline }: SettingTextProps & { id: string; labelId?: string; inline?: boolean }) {
  return (
    <span className={inline ? "setting-text is-inline" : "setting-text"}>
      <span id={labelId}>{label}</span>
      {hint && (
        <span id={id} className="setting-hint">
          {hint}
        </span>
      )}
    </span>
  );
}

interface SettingRowProps extends SettingTextProps {
  /**
   * The control, at the end of the row. The hint describes it: it takes this as its `aria-describedby`.
   * One whose name doesn't say what it is about takes the label's id too.
   */
  children: (hintId: string | undefined, labelId: string) => ReactNode;
}

export function SettingRow({ label, hint, children }: SettingRowProps) {
  const id = useId();
  return (
    <div className="setting-row">
      <SettingText label={label} hint={hint} id={id} labelId={`${id}-label`} />
      {children(hint ? id : undefined, `${id}-label`)}
    </div>
  );
}

interface SettingSwitchProps extends SettingTextProps {
  /** The hint on the label's line, cut at the end, instead of under it. */
  inline?: boolean;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** A setting that is on or off. A label, so the whole row flips it. */
export function SettingSwitch({ label, hint, inline, ...control }: SettingSwitchProps) {
  const id = useId();
  return (
    <label className="setting-row is-switch">
      <SettingText label={label} hint={hint} id={id} inline={inline} />
      <Switch label={label} describedBy={hint ? id : undefined} {...control} />
    </label>
  );
}

/** A command to run in a terminal: copied, or typed in one of the open folder, where Enter runs it. */
export function CommandLine({ command }: { command: string }) {
  const root = useActiveRoot();
  const addTerminal = useUi((s) => s.addTerminal);
  const closeSettings = useUi((s) => s.closeSettings);
  return (
    <div className="command-line">
      <code>{command}</code>
      <IconButton
        label="Copy command"
        onClick={() =>
          copyText(command)
            .then(() => useToasts.getState().show("Command copied"))
            .catch(reportError)
        }
      >
        <Copy size={15} />
      </IconButton>
      {root && (
        <IconButton
          label="Open in terminal"
          onClick={() => {
            closeSettings();
            addTerminal(root.id, command);
          }}
        >
          <SquareTerminal size={15} />
        </IconButton>
      )}
    </div>
  );
}

/** What is known of a connection. While `waiting`, its sign-in goes on in the browser. */
export type ConnectorState = ProviderState | "waiting" | "expired" | "signedOut" | "unreachable";

const STATUS: Record<ConnectorState, Status> = {
  connected: { tone: "good", label: "Connected" },
  waiting: { tone: "wait", label: "Continue in your browser…", running: true },
  loggedOut: { tone: "none", label: "Not connected" },
  notInstalled: { tone: "none", label: "Not installed" },
  expired: { tone: "wait", label: "Sign-in expired", icon: TriangleAlert },
  signedOut: { tone: "wait", label: "Signed out", icon: TriangleAlert },
  unreachable: { tone: "wait", label: "Can't reach it", icon: TriangleAlert },
};
const CHECK_FAILED: Status = { tone: "bad", label: "Couldn't check" };

/** What a connection's state is, in a pill. */
export function ConnectionBadge({ state }: { state: ConnectorState | null }) {
  const { label, tone, running, icon } = state ? STATUS[state] : CHECK_FAILED;
  return (
    <span className="connection-status" role="status">
      <span className={`status-chip is-${tone}`}>
        <StatusMark size={12} tone={tone} running={running} icon={icon} />
        {label}
      </span>
    </span>
  );
}

/** One line of a card. A long one is cut, and only then says it whole in a tooltip. */
function CutText({ text, className }: { text: string; className: string }) {
  const { handlers, tooltip } = useTooltip(text);
  return (
    <>
      <span
        {...handlers}
        className={`${className} truncate`}
        onPointerEnter={(e) => e.currentTarget.scrollWidth > e.currentTarget.clientWidth && handlers.onPointerEnter(e)}
      >
        {text}
      </span>
      {tooltip}
    </>
  );
}

interface ProviderConnectionCardProps {
  /** Whose mark it shows. */
  brand: Brand;
  name: string;
  /** A short chip under the name, after the account: the plan, or how it was connected. */
  tag?: string;
  /** Null before the first check ends, and after it failed. */
  state: ConnectorState | null;
  /** A check is running. What the last one said stays meanwhile. */
  checking: boolean;
  /** Under the name while not connected: what it is for. */
  description: string;
  /** Under the name otherwise: whose account it is, and such. */
  account?: (string | null | undefined)[];
  /** Why it can't be used, or why the last thing done here failed. */
  error?: string | null;
  /** Checks again. */
  onRefresh: () => void;
  /** Offered while not connected, when a sign-in lapsed, and with `renew`. */
  onConnect: () => void;
  /** Connected, but something about it asks for a new sign-in. */
  renew?: boolean;
  /** Stops waiting for the browser. */
  onCancel: () => void;
  /** Only where there is a sign-in to end. */
  onDisconnect?: () => void;
  disconnecting: boolean;
  /** Something else is being done to it, so it can't be disconnected. */
  busy?: boolean;
  /** A button of its own, such as Models. */
  extra?: ReactNode;
  /** Short things to know, under the account. */
  children?: ReactNode;
}

/** A connection of the app: an AI provider's or a forge's. Its state, whose it is and what to do with it. */
export function ProviderConnectionCard({
  brand,
  name,
  tag,
  state,
  checking,
  description,
  account = [],
  error,
  onRefresh,
  onConnect,
  renew = false,
  onCancel,
  onDisconnect,
  disconnecting,
  busy = false,
  extra,
  children,
}: ProviderConnectionCardProps) {
  const off = state === "loggedOut" || state === "notInstalled";
  const lapsed = state === "expired" || state === "signedOut";
  const who = off ? "" : account.filter(Boolean).join(" · ");
  /** "Try again" stays, busy, while the check it asked for runs: it has the focus. */
  const [retrying, setRetrying] = useState(false);
  const retry = state === "unreachable" || (!state && (!checking || retrying));
  const firstCheck = !state && checking;

  return (
    <div className="connection-card">
      <div className="connection-head">
        <BrandMark brand={brand} />
        <div className="connection-text">
          <div className="connection-title">
            <span className="connection-name truncate">{name}</span>
            {firstCheck ? (
              <Loading label={`Checking ${name}`} className="connection-status">
                <Skeleton width={84} height={20} round />
              </Loading>
            ) : (
              <ConnectionBadge state={state} />
            )}
          </div>
          <div className="connection-sub">
            {firstCheck ? (
              <Skeleton width={120} />
            ) : (
              <>
                {off && <CutText className="connection-detail" text={description} />}
                {who && <CutText className="connection-account" text={who} />}
                {tag && <span className="connection-tag">{tag}</span>}
              </>
            )}
          </div>
        </div>
        <div className="connection-actions">
          {state === "connected" && (
            // Not `disabled` while it checks: that would take the focus away.
            <IconButton label="Refresh status" aria-disabled={checking} onClick={() => !checking && onRefresh()}>
              {checking ? <Spinner size={15} /> : <RefreshCw size={15} />}
            </IconButton>
          )}
          {extra}
          {retry && (
            <Button
              className="btn btn-sm"
              busy={checking}
              onClick={() => {
                setRetrying(true);
                onRefresh();
              }}
            >
              Try again
            </Button>
          )}
          {(off || lapsed || state === "waiting" || (state === "connected" && renew)) && (
            // One button for all of these, so the focus stays on it as its job changes.
            <Button
              className={off || lapsed ? "btn btn-primary btn-sm" : "btn btn-sm"}
              onClick={state === "waiting" ? onCancel : onConnect}
            >
              {state === "waiting" ? "Cancel" : off ? (error ? "Try again" : "Connect") : "Reconnect"}
            </Button>
          )}
          {onDisconnect && state !== "waiting" && (
            <Button className="btn btn-sm" busy={disconnecting} disabled={busy} onClick={onDisconnect}>
              Disconnect
            </Button>
          )}
        </div>
      </div>
      {(error || children) && (
        <div className="connection-body">
          {error && (
            <span className="field-error" role="alert">
              {error}
            </span>
          )}
          {children}
        </div>
      )}
    </div>
  );
}

interface SettingsSheetProps {
  title: string;
  /** What the dialog is for, in a sentence under its title. */
  lead?: string;
  onClose: () => void;
  /** Never over another dialog (see `Sheet`). */
  first?: boolean;
  /** Stays under the title while the rest scrolls, such as a search field. */
  top?: ReactNode;
  /** The children are a `SheetBody` and a `SheetFoot`, for buttons that stay in sight. */
  hasFoot?: boolean;
  /** Gets what closes it, with its fade. */
  children: (close: () => void) => ReactNode;
}

/** A second dialog over Settings, or over what is open without it. All it holds sits in one centred column. */
export function SettingsSheet({ title, lead, onClose, first, top, hasFoot = false, children }: SettingsSheetProps) {
  return (
    <Sheet label={title} onClose={onClose} first={first}>
      {(close) => (
        <>
          <header className="settings-sheet-head">
            <div className="settings-sheet-close">
              <IconButton label="Close" shortcut="Esc" onClick={close}>
                <X size={15} />
              </IconButton>
            </div>
            <div className="settings-sheet-column">
              <h3 className="truncate">{title}</h3>
              {lead && <p className="settings-note">{lead}</p>}
            </div>
          </header>
          {top && <div className="settings-sheet-column is-top">{top}</div>}
          {hasFoot ? children(close) : <SheetBody>{children(close)}</SheetBody>}
        </>
      )}
    </Sheet>
  );
}

/** What scrolls of a `SettingsSheet`. */
export function SheetBody({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const fades = useScrollFades(ref, 24, { top: 0 });
  return (
    <div ref={ref} className={`settings-sheet-body ${fadeClasses(fades)}`}>
      <div className="settings-sheet-column">{children}</div>
    </div>
  );
}

/** What stays under it. */
export function SheetFoot({ children }: { children: ReactNode }) {
  return (
    <footer className="settings-sheet-foot">
      <div className="settings-sheet-column">{children}</div>
    </footer>
  );
}
