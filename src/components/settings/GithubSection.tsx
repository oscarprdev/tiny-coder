import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import * as api from "../../lib/commands";
import { copyText } from "../../lib/clipboard";
import { toAppError } from "../../lib/ipc";
import type { DeviceFlowInfo } from "../../lib/types";
import { reportError, useToasts } from "../../store/toasts";
import { useProfile } from "../../store/profile";
import { Button } from "../ui/Button";
import { GithubIcon } from "../ui/GithubIcon";
import { IconButton } from "../ui/IconButton";
import { ConnectorCard, SettingsPage } from "./parts";

type Flow =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "waiting"; info: DeviceFlowInfo }
  | { phase: "error"; message: string };

const OUTCOME_MESSAGE = {
  denied: "Authorization was denied.",
  expired: "The code expired.",
} as const;

export function GithubSection() {
  const profile = useProfile((s) => s.profile);
  const failed = useProfile((s) => s.failed);
  const load = useProfile((s) => s.load);
  const setProfile = useProfile((s) => s.set);
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [disconnecting, setDisconnecting] = useState(false);
  /** Identifies the latest sign-in so a cancelled one can't overwrite a newer one. */
  const attempt = useRef(0);

  // Leaving the dialog ends a sign-in that is still waiting.
  useEffect(() => () => void api.githubCancel().catch(() => {}), []);

  const connect = async () => {
    const mine = ++attempt.current;
    const latest = () => attempt.current === mine;
    setFlow({ phase: "starting" });
    try {
      if (!profile?.githubConfigured) {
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

  const login = profile?.githubLogin;
  const waiting = !login && flow.phase === "waiting" ? flow.info : null;

  return (
    <SettingsPage
      title="GitHub"
      lead={
        <>
          For pull requests and link previews.
          {profile &&
            (profile.githubConfigured
              ? " Asks for read and write access to your repositories."
              : " Uses the GitHub CLI's sign-in on this Mac.")}
        </>
      }
    >
      <ConnectorCard
        icon={<GithubIcon size={18} />}
        name="GitHub"
        state={!profile ? null : login ? "connected" : waiting ? "waiting" : "loggedOut"}
        checking={!profile && !failed}
        detail={login ? [`@${login}`] : []}
        error={!login && flow.phase === "error" ? flow.message : null}
        onRefresh={profile ? undefined : () => void load()}
        action={
          !profile ? null : login ? (
            <Button className="btn btn-sm" busy={disconnecting} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          ) : waiting ? (
            <Button className="btn btn-sm" onClick={() => void api.githubCancel()}>
              Cancel
            </Button>
          ) : (
            <Button className="btn btn-primary btn-sm" busy={flow.phase === "starting"} onClick={() => void connect()}>
              {flow.phase === "error" ? "Try again" : "Connect GitHub"}
            </Button>
          )
        }
      >
        {waiting && (
          <>
            <span>Enter this code on GitHub:</span>
            <div className="device-row">
              <code className="device-code">{waiting.userCode}</code>
              <IconButton
                label="Copy code"
                onClick={() =>
                  copyText(waiting.userCode)
                    .then(() => useToasts.getState().show("Code copied"))
                    .catch(reportError)
                }
              >
                <Copy size={15} />
              </IconButton>
              <Button
                className="btn btn-primary btn-sm"
                icon={<ExternalLink size={13} />}
                onClick={() => api.githubOpenVerification().catch(reportError)}
              >
                Open GitHub
              </Button>
            </div>
          </>
        )}
      </ConnectorCard>
    </SettingsPage>
  );
}
