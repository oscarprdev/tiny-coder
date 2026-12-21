import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Link2 } from "lucide-react";
import * as api from "../../lib/commands";
import { copyText } from "../../lib/clipboard";
import { toAppError } from "../../lib/ipc";
import type { DeviceFlowInfo } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { initials, useProfile } from "../../store/profile";
import { IconButton } from "../ui/IconButton";

export function AccountSection() {
  const profile = useProfile((s) => s.profile);
  const setProfile = useProfile((s) => s.set);
  const [name, setName] = useState(profile?.name ?? "");
  const [email, setEmail] = useState(profile?.email ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The profile can load after the dialog opens; fill the fields once, when it arrives.
  const loaded = profile !== null;
  useEffect(() => {
    if (!profile) return;
    setName(profile.name);
    setEmail(profile.email);
  }, [loaded]);

  if (!profile) return null;

  const dirty = name.trim() !== profile.name || email.trim() !== profile.email;

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile(name, email);
      setProfile(updated);
      setName(updated.name);
      setEmail(updated.email);
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section">
      <h2>Account</h2>

      <div className="settings-identity">
        <span className="avatar avatar-lg" aria-hidden>
          {initials(name || profile.name)}
        </span>
        <div className="settings-identity-text">
          <span className="settings-identity-name">{profile.name}</span>
          <span className="text-3">{profile.email || "No email"}</span>
        </div>
      </div>

      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input value={name} maxLength={60} placeholder="Default user" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            placeholder="you@example.com"
            spellCheck={false}
            aria-invalid={error !== null}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
          />
          {error && <span className="field-error">{error}</span>}
        </label>
        <div className="settings-actions">
          <button type="submit" className="btn btn-primary" disabled={!dirty || saving}>
            Save
          </button>
        </div>
      </form>

      <h3>GitHub</h3>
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

  const unavailable = !profile.githubConfigured;
  return (
    <div className="settings-card is-column">
      <div className="settings-card-row">
        <Link2 size={18} />
        <div className="settings-card-text">
          <span className="settings-card-title">Not connected</span>
          <span className="text-3">
            {unavailable ? "GitHub sign-in isn't set up in this build." : "Link your GitHub account."}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={unavailable || flow.phase === "starting"}
          onClick={() => void connect()}
        >
          {flow.phase === "error" ? "Try again" : "Connect GitHub"}
        </button>
      </div>
      {flow.phase === "error" && <span className="field-error">{flow.message}</span>}
    </div>
  );
}
