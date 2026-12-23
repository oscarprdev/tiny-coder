import { useEffect, useState } from "react";
import { ExternalLink, TriangleAlert } from "lucide-react";
import * as api from "../../lib/commands";
import type { GitlabStatus } from "../../lib/types";
import { useGitlab } from "../../store/gitlab";
import { reportError } from "../../store/toasts";
import { Button } from "../ui/Button";
import { GitLabIcon } from "../ui/GitLabIcon";
import { StatusMark } from "../ui/StatusMark";
import { CommandLine, ConnectorCard, type ConnectorState, SettingsPage } from "./parts";

/** A pasted token is said to expire this many days ahead. */
const EXPIRY_NOTICE_DAYS = 14;

export function GitlabSection() {
  const status = useGitlab((s) => s.status);
  const checking = useGitlab((s) => s.checking);
  const disconnecting = useGitlab((s) => s.disconnecting);
  const notReady = useGitlab((s) => s.notReady);
  const error = useGitlab((s) => s.error);
  const load = useGitlab((s) => s.load);
  const disconnect = useGitlab((s) => s.disconnect);

  // Look again on opening, and whenever the window comes back (`glab` may have signed in or out).
  useEffect(() => {
    const look = () => void load();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [load]);

  const connected = status?.state === "connected";
  const saved = status !== null && status.state !== "disconnected";
  // A new token is pasted over one that no longer works; `glab` is fixed in the terminal.
  const form = status !== null && (!saved || (status.state === "expired" && status.method === "token"));
  // What `glab` still needs: of the connection, else of the last attempt. A sign-in of its that
  // GitLab refuses is renewed the same way.
  const refused = status?.state === "expired" && status.method === "glab" && !status.needs;
  const step = status?.needs ? status : refused ? { ...status, needs: "login" as const } : notReady;
  const expires = connected ? expiryNotice(status.expiresAt) : null;

  return (
    <SettingsPage title="GitLab" lead="For merge requests, on gitlab.com or your company's GitLab.">
      <ConnectorCard
        icon={<GitLabIcon size={18} />}
        name="GitLab"
        state={status && stateOf(status)}
        checking={checking}
        detail={
          saved
            ? [
                status.name,
                status.login && `@${status.login}`,
                status.host,
                status.method === "glab" ? "through glab" : "with a token",
              ]
            : []
        }
        error={error ?? status?.detail}
        onRefresh={() => void load()}
        action={
          saved ? (
            <>
              {!connected && !form && (
                <Button className="btn btn-primary btn-sm" busy={checking} onClick={() => void load()}>
                  Check again
                </Button>
              )}
              <Button className="btn btn-sm" busy={disconnecting} onClick={() => void disconnect()}>
                Disconnect
              </Button>
            </>
          ) : null
        }
      >
        {connected && status.canWrite === false && (
          <Warning>This token can only read. Creating, merging and commenting need the api scope.</Warning>
        )}
        {expires && <Warning>{expires}</Warning>}
        {step?.needs === "install" && (
          <>
            <span>glab isn't installed or is too old. Install it, or paste a token.</span>
            <CommandLine command="brew install glab" />
          </>
        )}
        {step?.needs === "login" && (
          <>
            <span>Sign glab in to {step.host}:</span>
            <CommandLine command={`glab auth login --hostname ${step.host}`} />
          </>
        )}
        {form && <ConnectForm host={notReady?.host ?? status.host} />}
      </ConnectorCard>
    </SettingsPage>
  );
}

/** A host and a token. Without a token, the one button connects with `glab`. */
function ConnectForm({ host: initial }: { host: string }) {
  const connecting = useGitlab((s) => s.connecting);
  const connect = useGitlab((s) => s.connect);
  const [host, setHost] = useState(initial);
  const [token, setToken] = useState("");
  const pasted = token.trim();

  return (
    <form
      className="settings-form"
      onSubmit={(e) => {
        e.preventDefault();
        // Once sent, the field keeps no token.
        setToken("");
        void connect(host, pasted || undefined);
      }}
    >
      <label className="field">
        <span>Host</span>
        <input
          value={host}
          placeholder="gitlab.com"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => setHost(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Access token (leave empty to use glab)</span>
        <input type="password" value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
      </label>
      <div className="settings-actions">
        <Button
          className="btn btn-sm"
          icon={<ExternalLink size={13} />}
          onClick={() => api.gitlabOpenTokenPage(host).catch(reportError)}
        >
          Get a token
        </Button>
        <Button type="submit" className="btn btn-primary btn-sm" busy={connecting !== null} disabled={!host.trim()}>
          {pasted ? "Connect" : "Use glab"}
        </Button>
      </div>
    </form>
  );
}

function Warning({ children }: { children: string }) {
  return (
    <span className="connector-note">
      <StatusMark size={14} tone="wait" icon={TriangleAlert} />
      {children}
    </span>
  );
}

function stateOf({ state, needs }: GitlabStatus): ConnectorState {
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
