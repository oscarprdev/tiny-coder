// What the pages of Settings are made of.
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { Copy, RefreshCw, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import type { ProviderState } from "../../lib/types";
import { useScrollFade } from "../../lib/useScrollFade";
import { reportError, useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { Loading, Skeleton } from "../ui/Skeleton";
import { Spinner } from "../ui/Spinner";
import { type Status, StatusMark } from "../ui/StatusMark";
import { Switch } from "../ui/Switch";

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
function SettingText({ label, hint, id }: SettingTextProps & { id: string }) {
  return (
    <span className="setting-text">
      <span>{label}</span>
      {hint && (
        <span id={id} className="setting-hint">
          {hint}
        </span>
      )}
    </span>
  );
}

interface SettingRowProps extends SettingTextProps {
  /** The control, at the end of the row. The hint describes it: it takes this as its `aria-describedby`. */
  children: (hintId: string | undefined) => ReactNode;
}

export function SettingRow({ label, hint, children }: SettingRowProps) {
  const id = useId();
  return (
    <div className="setting-row">
      <SettingText label={label} hint={hint} id={id} />
      {children(hint ? id : undefined)}
    </div>
  );
}

interface SettingSwitchProps extends SettingTextProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** A setting that is on or off. A label, so the whole row flips it. */
export function SettingSwitch({ label, hint, ...control }: SettingSwitchProps) {
  const id = useId();
  return (
    <label className="setting-row is-switch">
      <SettingText label={label} hint={hint} id={id} />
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

/** `again` names the button that checks again, shown when the card has nothing else to do. */
type CardStatus = Status & { again?: string };

const STATUS: Record<ConnectorState, CardStatus> = {
  connected: { tone: "good", label: "Connected" },
  waiting: { tone: "wait", label: "Continue in your browser…", running: true },
  // Without an action of the card, these two are fixed in a terminal.
  loggedOut: { tone: "none", label: "Not connected", again: "Check again" },
  notInstalled: { tone: "none", label: "Not installed", again: "Check again" },
  expired: { tone: "wait", label: "Sign-in expired", icon: TriangleAlert, again: "Check again" },
  signedOut: { tone: "wait", label: "Signed out", icon: TriangleAlert, again: "Check again" },
  unreachable: { tone: "wait", label: "Can't reach it", icon: TriangleAlert, again: "Try again" },
};
const CHECKING: CardStatus = { tone: "none", label: "Checking…", running: true };
const CHECK_FAILED: CardStatus = { tone: "bad", label: "Couldn't check", again: "Try again" };

interface ConnectorCardProps {
  icon: ReactNode;
  name: string;
  /** A short word beside the name, such as how it was connected. */
  tag?: string;
  /** The status is a badge, as in the pull request dialog. */
  badge?: boolean;
  /** Null before the first check ends, and after it failed. */
  state: ConnectorState | null;
  /** A check is running. What the last one said stays meanwhile. */
  checking?: boolean;
  /** After the status, such as whose account it is. Each one wraps as a whole. */
  detail?: (string | null | undefined)[];
  /** Why the last thing done here failed. */
  error?: string | null;
  /** Checks again. */
  onRefresh?: () => void;
  /** The one thing to do now, such as Connect. */
  action?: ReactNode;
  /** What that takes: a command to run, a code to copy. */
  children?: ReactNode;
}

/** Something the app connects to: whether it is connected, and the next step when it is not. */
export function ConnectorCard({
  icon,
  name,
  tag,
  badge = false,
  state,
  checking = false,
  detail = [],
  error,
  onRefresh,
  action,
  children,
}: ConnectorCardProps) {
  const { label, again, ...mark } = state ? STATUS[state] : checking ? CHECKING : CHECK_FAILED;
  // A badge holds its own label, so the line after it is only the detail.
  const line = (badge ? detail : [label, ...detail]).filter(Boolean);
  /** "Try again" stays, busy, while the check it asked for runs: it has the focus. */
  const [retrying, setRetrying] = useState(false);
  const retry = again ?? (!state && retrying ? CHECK_FAILED.again : undefined);

  return (
    <div className={badge ? "connector has-badge" : "connector"}>
      <div className="connector-head">
        <span className="connector-mark">{icon}</span>
        <div className="connector-text">
          <span className="connector-name">
            {name}
            {tag && <span className="connector-tag">{tag}</span>}
          </span>
          <span className="connector-status" role="status">
            {badge ? (
              <span className={`status-chip is-${mark.tone}`}>
                <StatusMark {...mark} />
                {label}
              </span>
            ) : (
              <StatusMark size={14} {...mark} />
            )}
            <span>
              {line.map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && " "}
                  <span className="connector-part">{i < line.length - 1 ? `${part} ·` : part}</span>
                </Fragment>
              ))}
            </span>
          </span>
        </div>
        <div className="connector-actions">
          {onRefresh && state === "connected" && (
            // Not `disabled` while it checks: that would take the focus away.
            <IconButton label="Refresh status" aria-disabled={checking} onClick={() => !checking && onRefresh()}>
              {checking ? <Spinner size={15} /> : <RefreshCw size={15} />}
            </IconButton>
          )}
          {action ||
            (onRefresh && state !== "connected" && retry && (
              <Button
                className="btn btn-sm"
                busy={checking}
                onClick={() => {
                  setRetrying(true);
                  onRefresh();
                }}
              >
                {retry}
              </Button>
            ))}
        </div>
      </div>
      {(error || children) && (
        <div className="connector-body">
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

interface ProviderConnectionCardProps {
  icon: ReactNode;
  name: string;
  /** A short word beside the name, such as how it was connected. */
  tag?: string;
  /** Null before the first check ends, and after it failed. */
  state: ConnectorState | null;
  /** A check is running. What the last one said stays meanwhile. */
  checking: boolean;
  /** Beside the badge while not connected: what it is for. */
  description: string;
  /** Beside the badge otherwise: whose account it is, and such. */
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
  /** Short things to know, under the status. */
  children?: ReactNode;
}

/** A connection of the app: an AI provider's or a forge's. Its state, whose it is and what to do with it. */
export function ProviderConnectionCard({
  icon,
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
  const { label, tone, running, icon: mark } = state ? STATUS[state] : CHECK_FAILED;
  const off = state === "loggedOut" || state === "notInstalled";
  const lapsed = state === "expired" || state === "signedOut";
  const detail = off ? description : account.filter(Boolean).join(" · ");
  /** "Try again" stays, busy, while the check it asked for runs: it has the focus. */
  const [retrying, setRetrying] = useState(false);
  const retry = state === "unreachable" || (!state && (!checking || retrying));

  return (
    <div className="connection-card">
      <div className="connection-head">
        <span className="connection-mark">{icon}</span>
        <div className="connection-text">
          <span className="connection-name">
            {name}
            {tag && <span className="connection-tag">{tag}</span>}
          </span>
          {!state && checking ? (
            <Loading label={`Checking ${name}`} className="connection-status">
              <Skeleton width={104} height={26} round />
              <Skeleton width={120} />
            </Loading>
          ) : (
            <span className="connection-status" role="status">
              <span className={`status-chip is-${tone}`}>
                <StatusMark tone={tone} running={running} icon={mark} />
                {label}
              </span>
              {detail && <span className="connection-detail">{detail}</span>}
            </span>
          )}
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
          {state === "waiting" && (
            <Button className="btn btn-sm" onClick={onCancel}>
              Cancel
            </Button>
          )}
          {(off || lapsed) && (
            <Button className="btn btn-primary btn-sm" onClick={onConnect}>
              {lapsed ? "Reconnect" : error ? "Try again" : "Connect"}
            </Button>
          )}
          {state === "connected" && renew && (
            <Button className="btn btn-sm" onClick={onConnect}>
              Reconnect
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
  onClose: () => void;
  /** Gets what closes it, with its fade. */
  children: (close: () => void) => ReactNode;
}

/** A second dialog over Settings. */
export function SettingsSheet({ title, onClose, children }: SettingsSheetProps) {
  return (
    <Sheet label={title} onClose={onClose} overSettings>
      {(close) => (
        <>
          <header className="pull-head">
            <div className="pull-title">
              <h3 className="truncate">{title}</h3>
              <div className="flex-1" />
              <IconButton label="Close" shortcut="Esc" onClick={close}>
                <X size={15} />
              </IconButton>
            </div>
          </header>
          <SheetBody>{children(close)}</SheetBody>
        </>
      )}
    </Sheet>
  );
}

function SheetBody({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useScrollFade(ref, 20);
  return (
    <div ref={ref} className={`settings-sheet-body scroll-fade${more ? " has-more" : ""}`}>
      {children}
    </div>
  );
}
