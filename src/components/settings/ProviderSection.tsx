import { useEffect, useState } from "react";
import { PROVIDERS } from "../../lib/providers";
import type { Provider } from "../../lib/types";
import { planLabel, useAi } from "../../store/ai";
import { Button } from "../ui/Button";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ModelSwitches } from "./ModelSwitches";
import { CommandLine, ConnectorCard, SettingsPage } from "./parts";

/** An AI provider's page: whether its CLI can be used, what to do when it can't, and its models. */
export function ProviderSection({ provider }: { provider: Provider }) {
  const { name, lead, install, signInCommand } = PROVIDERS[provider];
  const { status, checking, signIn: flow } = useAi((s) => s.providers[provider]);
  const refresh = useAi((s) => s.refresh);
  const signIn = useAi((s) => s.signIn);
  const cancelSignIn = useAi((s) => s.cancelSignIn);
  const signOut = useAi((s) => s.signOut);
  const [disconnecting, setDisconnecting] = useState(false);

  // Look again on opening, and whenever the window comes back (the user may have signed in or out elsewhere).
  useEffect(() => {
    const look = () => void refresh(provider);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [refresh, provider]);

  const disconnect = async () => {
    setDisconnecting(true);
    await signOut(provider);
    setDisconnecting(false);
  };

  const state = status?.state ?? null;
  const connected = state === "connected";
  const waiting = state === "loggedOut" && flow.phase === "waiting";
  const plan = planLabel(status?.plan ?? null);
  const error = !connected && flow.phase === "failed" ? flow.message : null;
  // What to run in a terminal, when that is the next step.
  const step =
    state === "notInstalled"
      ? { what: "install it", command: install }
      : state === "loggedOut" && signInCommand !== null
        ? { what: "sign in", command: signInCommand }
        : null;

  return (
    <SettingsPage title={name} lead={lead}>
      <ConnectorCard
        icon={<ProviderIcon provider={provider} size={18} />}
        name={name}
        state={waiting ? "waiting" : state}
        checking={checking}
        detail={connected ? [status?.account, plan && `${plan} plan`].filter(Boolean).join(" · ") : null}
        error={error}
        onRefresh={waiting ? undefined : () => void refresh(provider)}
        action={
          signInCommand !== null ? null : connected ? (
            status?.signedIn && (
              <Button className="btn btn-sm" busy={disconnecting} onClick={() => void disconnect()}>
                Disconnect
              </Button>
            )
          ) : waiting ? (
            <Button className="btn btn-sm" onClick={() => cancelSignIn(provider)}>
              Cancel
            </Button>
          ) : (
            state === "loggedOut" && (
              <Button className="btn btn-primary btn-sm" onClick={() => void signIn(provider)}>
                {flow.phase === "failed" ? "Try again" : `Connect ${name}`}
              </Button>
            )
          )
        }
      >
        {(status?.detail || step) && (
          <>
            {status?.detail && status.detail !== error && <span>{status.detail}</span>}
            {step && (
              <>
                <span>{`Run this in a terminal to ${step.what}, then refresh.`}</span>
                <CommandLine command={step.command} />
              </>
            )}
          </>
        )}
      </ConnectorCard>

      <ModelSwitches provider={provider} />
    </SettingsPage>
  );
}
