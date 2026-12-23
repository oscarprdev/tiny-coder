import { type ComponentType, useEffect, useId, useLayoutEffect, useState } from "react";
import { Copy, ExternalLink, TriangleAlert } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import * as api from "../../lib/commands";
import { FORGES } from "../../lib/forge";
import type { ConnectionMethod, ConnectionStatus, Forge } from "../../lib/types";
import { CONNECTIONS } from "../../store/connections";
import { reportError, useToasts } from "../../store/toasts";
import { Button } from "../ui/Button";
import { GithubIcon } from "../ui/GithubIcon";
import { GitLabIcon } from "../ui/GitLabIcon";
import { IconButton } from "../ui/IconButton";
import { StatusMark } from "../ui/StatusMark";
import { CommandLine, type ConnectorState, ProviderConnectionCard, SettingsPage, SettingsSheet } from "./parts";

/** A token is said to expire this many days ahead. */
const EXPIRY_NOTICE_DAYS = 14;

const ICONS: Record<Forge, ComponentType<{ size?: number }>> = { github: GithubIcon, gitlab: GitLabIcon };

const FORGE_IDS = Object.keys(FORGES) as Forge[];

/** The tag that says how a connection was made. */
const HOW: Record<ConnectionMethod, (cli: string) => string> = {
  token: () => "token",
  cli: (cli) => cli,
  browser: () => "browser",
};

/** The connections of the forges, the same for GitHub and GitLab. */
export function GitSection() {
  // Look again on opening, and whenever the window comes back (the CLI may have signed in or out).
  // Before the first paint, which would say that the checks failed.
  useLayoutEffect(() => {
    const look = () => FORGE_IDS.forEach((forge) => void CONNECTIONS[forge].getState().load());
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  return (
    <SettingsPage title="Git" lead="Pull requests, merge requests and link previews.">
      {FORGE_IDS.map((forge) => (
        <ForgeCard key={forge} forge={forge} />
      ))}
    </SettingsPage>
  );
}

function ForgeCard({ forge }: { forge: Forge }) {
  const words = FORGES[forge];
  const { connection } = words;
  const { status, checking, connecting, code, disconnecting, error, load, cancelSignIn, disconnect } =
    CONNECTIONS[forge]();
  const Icon = ICONS[forge];
  /** The ways to connect are in the second dialog. */
  const [open, setOpen] = useState(false);

  const connected = status?.state === "connected";
  const saved = status !== null && status.state !== "disconnected";
  const readOnly = connected && status.canWrite === false;
  const expires = connected ? expiryNotice(status.expiresAt) : null;
  // No port or path belongs to the default host, and it would only make the line wrap.
  const ownHost = status && status.host !== connection.host ? status.host : null;

  return (
    <>
      <ProviderConnectionCard
        icon={<Icon size={20} />}
        name={words.name}
        tag={saved && status.method ? HOW[status.method](connection.cli) : undefined}
        state={code ? "waiting" : status && stateOf(status)}
        checking={checking}
        description={connection.lead}
        account={saved ? [status.login && `@${status.login}`, ownHost] : []}
        // While the dialog is open, it says what went wrong.
        error={open || code ? null : (error ?? status?.detail)}
        onRefresh={() => void load()}
        onConnect={() => setOpen(true)}
        renew={readOnly || expires !== null}
        onCancel={cancelSignIn}
        onDisconnect={saved ? () => void disconnect() : undefined}
        disconnecting={disconnecting}
        busy={connecting !== null}
      >
        {readOnly && (
          <Warning>{`This sign-in can only read. Creating, merging and commenting need the ${connection.writeScope} scope.`}</Warning>
        )}
        {expires && <Warning>{expires}</Warning>}
      </ProviderConnectionCard>

      {open && (
        <SettingsSheet title={`Connect ${words.name}`} onClose={() => setOpen(false)}>
          {(close) => <Connect forge={forge} close={close} />}
        </SettingsSheet>
      )}
    </>
  );
}

/** The second dialog of a forge: the ways to connect, and what each still needs. */
function Connect({ forge, close }: { forge: Forge; close: () => void }) {
  const words = FORGES[forge];
  const { connection } = words;
  const { status, code, notReady, error, cancelSignIn } = CONNECTIONS[forge]();
  const [typedHost, setHost] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const host = typedHost ?? notReady?.host ?? status?.host ?? connection.host;
  const signsInHere = status?.browser === true && bareHost(host.trim()) === connection.host;

  // Closing the dialog, or leaving the page, ends a sign-in that is still waiting.
  useEffect(() => () => CONNECTIONS[forge].getState().cancelSignIn(), [forge]);

  const connected = status?.state === "connected";
  // Closes once connected. One that already was, to renew it, closes when an attempt connects.
  const [wasConnected] = useState(connected);
  useEffect(() => {
    if (connected && !wasConnected) close();
  }, [connected, wasConnected, close]);

  // What the CLI still needs: of the connection, else of the last attempt. A sign-in of its that
  // the forge refuses is renewed the same way.
  const refused = status?.state === "expired" && status.method === "cli" && !status.needs;
  const step = status?.needs ? status : refused ? { ...status, needs: "login" as const } : notReady;
  const why = code ? null : (error ?? status?.detail);

  return (
    <>
      {why && (
        <span className="field-error" role="alert">
          {why}
        </span>
      )}
      {connected && status.canWrite === false && status.method === "cli" && (
        <div className="settings-sheet-group">
          <span>{`To let ${connection.cli} write:`}</span>
          <CommandLine command={connection.writeCommand(status.host)} />
        </div>
      )}
      {code ? (
        <div className="settings-sheet-group">
          <span>Enter this code on {words.name}:</span>
          <div className="device-row">
            <code className="device-code">{code.userCode}</code>
            <IconButton
              label="Copy code"
              onClick={() =>
                copyText(code.userCode)
                  .then(() => useToasts.getState().show("Code copied"))
                  .catch(reportError)
              }
            >
              <Copy size={15} />
            </IconButton>
          </div>
          <div className="settings-actions">
            <Button className="btn" onClick={cancelSignIn}>
              Cancel
            </Button>
            <Button
              className="btn btn-primary"
              icon={<ExternalLink size={13} />}
              onClick={() => api.connectorSignInOpen(forge).catch(reportError)}
            >
              Open {words.name}
            </Button>
          </div>
        </div>
      ) : (
        <Methods
          forge={forge}
          host={host}
          onHost={setHost}
          token={token}
          onToken={setToken}
          signsInHere={signsInHere}
          onConnected={close}
        />
      )}
      {!code && step?.needs === "install" && (
        <div className="settings-sheet-group">
          <span>{connection.cli} isn't installed or is too old. Install it, then sign in:</span>
          <CommandLine command={`brew install ${connection.cli}`} />
          <CommandLine command={connection.loginCommand(step.host)} />
        </div>
      )}
      {!code && step?.needs === "login" && (
        <div className="settings-sheet-group">
          <span>
            Sign {connection.cli} in to {step.host}:
          </span>
          <CommandLine command={connection.loginCommand(step.host)} />
        </div>
      )}
    </>
  );
}

interface MethodsProps {
  forge: Forge;
  host: string;
  onHost: (host: string) => void;
  token: string;
  onToken: (token: string) => void;
  signsInHere: boolean;
  onConnected: () => void;
}

/** The ways to connect, always in this order: the browser, a token, the CLI. */
function Methods({ forge, host, onHost, token, onToken, signsInHere, onConnected }: MethodsProps) {
  const words = FORGES[forge];
  const { connection } = words;
  const { connecting, disconnecting, signIn, connectToken, connectCli } = CONNECTIONS[forge]();
  const tokenId = useId();
  const server = host.trim();
  const closeIfDone = (connected: boolean) => connected && onConnected();

  return (
    <div className="connect-methods">
      <label className="field">
        <span>Server</span>
        <input
          value={host}
          placeholder={connection.host}
          readOnly={!connection.selfManaged}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => onHost(e.target.value)}
        />
      </label>
      {signsInHere && (
        <div className="settings-actions">
          <Button
            className="btn btn-primary"
            busy={connecting === "browser"}
            disabled={disconnecting}
            onClick={() => {
              // The field keeps the host that was tried, whatever the answer.
              onHost(host);
              void signIn(server).then(closeIfDone);
            }}
          >
            Sign in with {words.name}
          </Button>
        </div>
      )}
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token.trim() || !server || disconnecting) return;
          // Once sent, the field keeps no token.
          onHost(host);
          onToken("");
          void connectToken(server, token.trim()).then(closeIfDone);
        }}
      >
        <div className="field">
          <div className="field-head">
            <label htmlFor={tokenId}>Access token</label>
            <button
              type="button"
              className="text-btn"
              disabled={!server}
              onClick={() => api.connectorOpenTokenPage(forge, server).catch(reportError)}
            >
              Get a token
            </button>
          </div>
          <input
            id={tokenId}
            type="password"
            value={token}
            autoComplete="off"
            onChange={(e) => onToken(e.target.value)}
          />
        </div>
        <div className="settings-actions">
          <Button
            type="submit"
            className={`btn${signsInHere ? "" : " btn-primary"}`}
            busy={connecting === "token"}
            disabled={!server || !token.trim() || disconnecting}
          >
            Connect
          </Button>
        </div>
      </form>
      <div className="connect-cli">
        <span>Already signed in with the {connection.cli} CLI?</span>
        <Button
          className="btn"
          busy={connecting === "cli"}
          disabled={!server || disconnecting}
          onClick={() => {
            onHost(host);
            void connectCli(server).then(closeIfDone);
          }}
        >
          Use {connection.cli}
        </Button>
      </div>
    </div>
  );
}

/** A host as typed, without the `https://` or the slash it may come with. */
function bareHost(input: string): string {
  return input
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/+$/, "");
}

function Warning({ children }: { children: string }) {
  return (
    <span className="connection-note">
      <StatusMark size={14} tone="wait" icon={TriangleAlert} />
      {children}
    </span>
  );
}

function stateOf({ state, needs }: ConnectionStatus): ConnectorState {
  if (state === "disconnected") return "loggedOut";
  if (state === "expired") return needs ? "signedOut" : "expired";
  return state;
}

/** What to say when the day a token stops working is near. */
function expiryNotice(day: string | null): string | null {
  if (!day) return null;
  // A token stops at midnight UTC, which is how a bare day is read.
  const days = Math.ceil((Date.parse(day) - Date.now()) / 86_400_000);
  if (!(days <= EXPIRY_NOTICE_DAYS)) return null;
  if (days <= 0) return "The token expires today.";
  return days === 1 ? "The token expires tomorrow." : `The token expires in ${days} days.`;
}
