import { useEffect, useRef, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import * as api from "../../lib/commands";
import { copyText } from "../../lib/clipboard";
import { toAppError } from "../../lib/ipc";
import type { GrokLoginOutcome, GrokStatus } from "../../lib/types";
import { useAi } from "../../store/ai";
import { reportError, useToasts } from "../../store/toasts";
import { Button } from "../ui/Button";
import { GrokIcon } from "../ui/GrokIcon";
import { IconButton } from "../ui/IconButton";
import { Spinner } from "../ui/Spinner";
import { ModelSwitches } from "./ModelSwitches";

const INSTALL_COMMAND = "curl -fsSL https://x.ai/cli/install.sh | bash";

type Flow = { phase: "idle" } | { phase: "waiting" } | { phase: "error"; message: string };

const FAILURE: Partial<Record<GrokLoginOutcome, string>> = {
  denied: "Authorization was denied.",
  expired: "The login expired.",
};

export function GrokSection() {
  const status = useAi((s) => s.grokStatus);
  const checking = useAi((s) => s.grokChecking);
  const refresh = useAi((s) => s.refreshGrok);
  const setStatus = useAi((s) => s.setGrokStatus);
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [disconnecting, setDisconnecting] = useState(false);
  /** Identifies the latest sign-in so a cancelled one can't overwrite a newer one. */
  const attempt = useRef(0);

  // Look again on opening, and whenever the window comes back (the user may have signed in or out elsewhere).
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  // Leaving the dialog ends a sign-in that is still waiting.
  useEffect(() => () => void api.grokCancelLogin().catch(() => {}), []);

  const connect = async () => {
    const mine = ++attempt.current;
    setFlow({ phase: "waiting" });
    try {
      const result = await api.grokLogin();
      if (attempt.current !== mine) return;
      setStatus(result.status);
      const message = FAILURE[result.outcome];
      setFlow(message ? { phase: "error", message } : { phase: "idle" });
    } catch (e) {
      if (attempt.current === mine) setFlow({ phase: "error", message: toAppError(e).message });
    }
  };

  const cancel = () => {
    attempt.current += 1;
    setFlow({ phase: "idle" });
    void api.grokCancelLogin().catch(() => {});
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      setStatus(await api.grokLogout());
    } catch (e) {
      reportError(e);
    } finally {
      setDisconnecting(false);
    }
  };

  const view = describe(status);
  const waiting = flow.phase === "waiting";

  return (
    <section className="settings-section">
      <h2>Grok</h2>
      <p className="settings-lead">
        Chats run through the Grok CLI on this Mac. Grok can edit files in the thread&apos;s folder; shell commands are denied.
      </p>

      <div className="settings-card is-column provider-card">
        <div className="settings-card-row">
          <GrokIcon size={18} />
          <span className="settings-card-title">Grok</span>
          <span className={`status-pill is-${view.tone}`}>{checking && !status ? "Checking…" : view.label}</span>
          <IconButton label="Refresh status" disabled={checking || waiting} onClick={() => void refresh()}>
            {checking ? <Spinner size={15} /> : <RefreshCw size={15} />}
          </IconButton>
          {status?.state === "connected" && (
            <Button className="btn btn-sm" busy={disconnecting} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          )}
          {status?.state === "loggedOut" &&
            (waiting ? (
              <button type="button" className="btn btn-sm" onClick={cancel}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => void connect()}>
                {flow.phase === "error" ? "Try again" : "Connect Grok"}
              </button>
            ))}
        </div>
        <div className="provider-body">
          <span className="text-3">{waiting ? "Finish signing in in your browser…" : view.detail}</span>
          {flow.phase === "error" && <span className="field-error">{flow.message}</span>}
          {status?.state === "notInstalled" && (
            <div className="settings-card-row">
              <code className="install-command">{INSTALL_COMMAND}</code>
              <IconButton
                label="Copy install command"
                onClick={() =>
                  copyText(INSTALL_COMMAND)
                    .then(() => useToasts.getState().show("Command copied"))
                    .catch(reportError)
                }
              >
                <Copy size={15} />
              </IconButton>
            </div>
          )}
        </div>
      </div>

      <ModelSwitches provider="grok" />
    </section>
  );
}

function describe(status: GrokStatus | null): { label: string; detail: string; tone: "on" | "off" | "idle" } {
  if (!status) return { label: "Checking…", detail: "Looking for Grok", tone: "idle" };
  switch (status.state) {
    case "connected":
      return { label: "Connected", detail: "Signed in", tone: "on" };
    case "loggedOut":
      return { label: "Not connected", detail: "Sign in with your browser to use Grok.", tone: "off" };
    case "notInstalled":
      return { label: "Not installed", detail: "Install Grok in a terminal, then refresh.", tone: "off" };
  }
}
