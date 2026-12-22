import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Link2 } from "lucide-react";
import * as api from "../../lib/commands";
import { copyText } from "../../lib/clipboard";
import { toAppError } from "../../lib/ipc";
import type { DeviceFlowInfo } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { useProfile } from "../../store/profile";
import { IconButton } from "../ui/IconButton";

export function GithubSection() {
  return (
    <section className="settings-section">
      <h2>GitHub</h2>
      <p className="settings-lead">
        Sign in for pull requests and link previews. Asks for read and write access to your repositories.
      </p>
      <GithubBlock />
    </section>
  );
}

type Flow =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "waiting"; info: DeviceFlowInfo }
  | { phase: "error"; message: string };

const OUTCOME_MESSAGE = {
  denied: "Authorization was denied.",
  expired: "The code expired.",
} as const;

function GithubBlock() {
  const profile = useProfile((s) => s.profile);
  const setProfile = useProfile((s) => s.set);
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [disconnecting, setDisconnecting] = useState(false);
  /** Identifies the latest sign-in so a cancelled one can't overwrite a newer one. */
  const attempt = useRef(0);

  // Leaving the dialog ends a sign-in that is still waiting.
  useEffect(() => () => void api.githubCancel().catch(() => {}), []);

  if (!profile) return null;

  const connect = async () => {
    const mine = ++attempt.current;
    const latest = () => attempt.current === mine;
    setFlow({ phase: "starting" });
    try {
      if (!profile.githubConfigured) {
        const connected = await api.githubConnectCli();
        setProfile(connected);
        if (latest()) setFlow({ phase: "idle" });
        return;
      }
      const info = await api.githubStart();
      if (!latest()) return;
      setFlow({ phase: "waiting", info });
      const result = await api.githubWait();
      if (!latest()) return;
      if (result.status === "connected" && result.profile) {
        setProfile(result.profile);
        setFlow({ phase: "idle" });
      } else if (result.status === "cancelled") {
        setFlow({ phase: "idle" });
      } else {
        setFlow({ phase: "error", message: OUTCOME_MESSAGE[result.status as keyof typeof OUTCOME_MESSAGE] });
      }
    } catch (e) {
      if (latest()) setFlow({ phase: "error", message: toAppError(e).message });
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      setProfile(await api.githubDisconnect());
    } catch (e) {
      reportError(e);
    } finally {
      setDisconnecting(false);
    }
  };

  if (profile.githubLogin) {
    return (
      <div className="settings-card">
        <Link2 size={18} />
        <div className="settings-card-text">
          <span className="settings-card-title">@{profile.githubLogin}</span>
          <span className="text-3">Connected</span>
        </div>
        <button type="button" className="btn btn-sm" disabled={disconnecting} onClick={() => void disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  if (flow.phase === "waiting") {
    const { info } = flow;
    return (
      <div className="settings-card is-column">
        <div className="settings-card-row">
          <Link2 size={18} />
          <div className="settings-card-text">
            <span className="settings-card-title">Enter this code on GitHub</span>
            <span className="text-3">Waiting for you to authorize…</span>
          </div>
        </div>
        <div className="settings-card-row">
          <code className="device-code">{info.userCode}</code>
          <IconButton
            label="Copy code"
            onClick={() =>
              copyText(info.userCode)
                .then(() => useToasts.getState().show("Code copied"))
                .catch(reportError)
            }
          >
            <Copy size={15} />
          </IconButton>
          <div className="flex-1" />
          <button type="button" className="btn btn-sm" onClick={() => api.githubOpenVerification().catch(reportError)}>
            <ExternalLink size={13} />
            Open GitHub
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void api.githubCancel()}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-card is-column">
      <div className="settings-card-row">
        <Link2 size={18} />
        <div className="settings-card-text">
          <span className="settings-card-title">Not connected</span>
          <span className="text-3">
            {profile.githubConfigured ? "Link your GitHub account." : "Uses your GitHub CLI sign-in."}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={flow.phase === "starting"}
          onClick={() => void connect()}
        >
          {flow.phase === "error" ? "Try again" : "Connect GitHub"}
        </button>
      </div>
      {flow.phase === "error" && <span className="field-error">{flow.message}</span>}
    </div>
  );
}
