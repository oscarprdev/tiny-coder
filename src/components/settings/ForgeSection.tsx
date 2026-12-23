import { type ComponentType, useEffect, useId, useState } from "react";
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
import { CommandLine, ConnectorCard, type ConnectorState, SettingsPage } from "./parts";

/** A token is said to expire this many days ahead. */
const EXPIRY_NOTICE_DAYS = 14;

const ICONS: Record<Forge, ComponentType<{ size?: number }>> = { github: GithubIcon, gitlab: GitLabIcon };

/** The tag that says how a connection was made. */
const HOW: Record<ConnectionMethod, (cli: string) => string> = {
  token: () => "token",
  cli: (cli) => cli,
  browser: () => "browser",
};

/** The page of a forge's connection, the same for GitHub and GitLab. */
export function ForgeSection({ forge }: { forge: Forge }) {
  const words = FORGES[forge];
  const { connection } = words;
  const { status, checking, connecting, code, disconnecting, notReady, error, load, cancelSignIn, disconnect } =
    CONNECTIONS[forge]();
  const Icon = ICONS[forge];

  // Look again on opening, and whenever the window comes back (the CLI may have signed in or out).
  useEffect(() => {
    const look = () => void load();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [load]);
  // Leaving the page ends a sign-in that is still waiting.
  useEffect(() => () => CONNECTIONS[forge].getState().cancelSignIn(), [forge]);

  const connected = status?.state === "connected";
  const saved = status !== null && status.state !== "disconnected";
  const readOnly = connected && status.canWrite === false;
  // Connecting again is the same three ways.
  const offer =
    status !== null && !code && (status.state === "disconnected" || status.state === "expired" || readOnly);
  // What the CLI still needs: of the connection, else of the last attempt. A sign-in of its that
  // the forge refuses is renewed the same way.
  const refused = status?.state === "expired" && status.method === "cli" && !status.needs;
  const step = status?.needs ? status : refused ? { ...status, needs: "login" as const } : notReady;
  const expires = connected ? expiryNotice(status.expiresAt) : null;

  return (
    <SettingsPage title={words.name} lead={connection.lead}>
      <ConnectorCard
        icon={<Icon size={18} />}
        name={words.name}
        tag={saved && status.method ? HOW[status.method](connection.cli) : undefined}
        state={code ? "waiting" : status && stateOf(status)}
        checking={checking}
        detail={saved ? [status.name, status.login && `@${status.login}`, status.host] : []}
        error={code ? null : (error ?? status?.detail)}
        // Without a connection there is nothing to check.
        onRefresh={!status || connected ? () => void load() : undefined}
        action={
          code ? (
            <Button className="btn btn-sm" onClick={cancelSignIn}>
              Cancel
            </Button>
          ) : saved ? (
            <>
              {status.state === "unreachable" && (
                <Button className="btn btn-primary btn-sm" busy={checking} onClick={() => void load()}>
                  Try again
                </Button>
              )}
              <Button
                className="btn btn-sm"
                busy={disconnecting}
                disabled={connecting !== null}
                onClick={() => void disconnect()}
              >
                Disconnect
              </Button>
            </>
          ) : null
        }
      >
        {code && (
          <>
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
              <Button
                className="btn btn-primary btn-sm"
                icon={<ExternalLink size={13} />}
                onClick={() => api.connectorSignInOpen(forge).catch(reportError)}
              >
                Open {words.name}
              </Button>
            </div>
          </>
        )}
        {readOnly && (
          <>
            <Warning>{`This sign-in can only read. Creating, merging and commenting need the ${connection.writeScope} scope.`}</Warning>
            {status.method === "cli" && <CommandLine command={connection.writeCommand(status.host)} />}
          </>
        )}
        {expires && <Warning>{expires}</Warning>}
        {offer && <Methods forge={forge} initialHost={notReady?.host ?? status.host} browser={status.browser} />}
        {offer && step?.needs === "install" && (
          <>
            <span>{connection.cli} isn't installed or is too old. Install it, then sign in:</span>
            <CommandLine command={`brew install ${connection.cli}`} />
            <CommandLine command={connection.loginCommand(step.host)} />
          </>
        )}
        {offer && step?.needs === "login" && (
          <>
            <span>
              Sign {connection.cli} in to {step.host}:
            </span>
            <CommandLine command={connection.loginCommand(step.host)} />
          </>
        )}
        {status?.state === "disconnected" && !code && <span className="connector-note">{connection.anonymous}</span>}
      </ConnectorCard>
    </SettingsPage>
  );
}

interface MethodsProps {
  forge: Forge;
  initialHost: string;
  browser: boolean;
}

/** The ways to connect, always in this order: the browser, a token, the CLI. */
function Methods({ forge, initialHost, browser }: MethodsProps) {
  const words = FORGES[forge];
  const { connection } = words;
  const { connecting, disconnecting, signIn, connectToken, connectCli } = CONNECTIONS[forge]();
  const [host, setHost] = useState(initialHost);
  const [token, setToken] = useState("");
  const tokenId = useId();
  const server = host.trim();
  const signsInHere = browser && bareHost(server) === connection.host;

  return (
    <div className="connect-methods">
      {connection.selfManaged && (
        <label className="field">
          <span>Server</span>
          <input
            value={host}
            placeholder={connection.host}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => setHost(e.target.value)}
          />
        </label>
      )}
      {signsInHere && (
        <Button
          className="btn btn-primary btn-sm connect-method"
          busy={connecting === "browser"}
          disabled={disconnecting}
          onClick={() => void signIn(server)}
        >
          Sign in with {words.name}
        </Button>
      )}
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token.trim() || !server || disconnecting) return;
          // Once sent, the field keeps no token.
          setToken("");
          void connectToken(server, token.trim());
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
          <div className="field-row">
            <input
              id={tokenId}
              type="password"
              value={token}
              autoComplete="off"
              onChange={(e) => setToken(e.target.value)}
            />
            <Button
              type="submit"
              className={`btn btn-sm${signsInHere ? "" : " btn-primary"}`}
              busy={connecting === "token"}
              disabled={!server || !token.trim() || disconnecting}
            >
              Connect
            </Button>
          </div>
        </div>
      </form>
      <div className="connect-cli">
        <span>Already signed in with the {connection.cli} CLI?</span>
        <Button
          className="btn btn-sm"
          busy={connecting === "cli"}
          disabled={!server || disconnecting}
          onClick={() => void connectCli(server)}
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
    <span className="connector-note">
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
