import { useEffect, useRef, useState } from "react";
import * as api from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import type { GrokLoginOutcome } from "../../lib/types";
import { useAi } from "../../store/ai";
import { reportError } from "../../store/toasts";
import { Button } from "../ui/Button";
import { GrokIcon } from "../ui/GrokIcon";
import { ModelSwitches } from "./ModelSwitches";
import { CommandLine, ConnectorCard, SettingsPage } from "./parts";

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

  const state = status?.state ?? null;
  const waiting = state === "loggedOut" && flow.phase === "waiting";

  return (
    <SettingsPage
      title="Grok"
      lead="Chats run through the Grok CLI on this Mac. Grok can edit files in the thread's folder; shell commands are denied."
    >
      <ConnectorCard
        icon={<GrokIcon size={18} />}
        name="Grok"
        state={waiting ? "waiting" : state}
        checking={checking}
        error={flow.phase === "error" ? flow.message : null}
        onRefresh={waiting ? undefined : () => void refresh()}
        action={
          state === "connected" ? (
            <Button className="btn btn-sm" busy={disconnecting} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          ) : waiting ? (
            <Button className="btn btn-sm" onClick={cancel}>
              Cancel
            </Button>
          ) : (
            state === "loggedOut" && (
              <Button className="btn btn-primary btn-sm" onClick={() => void connect()}>
                {flow.phase === "error" ? "Try again" : "Connect Grok"}
              </Button>
            )
          )
        }
      >
        {state === "notInstalled" && (
          <>
            <span>Run this in a terminal to install it, then refresh.</span>
            <CommandLine command={INSTALL_COMMAND} />
          </>
        )}
      </ConnectorCard>

      <ModelSwitches provider="grok" />
    </SettingsPage>
  );
}
