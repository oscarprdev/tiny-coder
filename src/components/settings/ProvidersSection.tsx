import { useEffect, useLayoutEffect, useState } from "react";
import { PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import type { Provider } from "../../lib/types";
import { planLabel, useAi } from "../../store/ai";
import { Button } from "../ui/Button";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ModelsSheet } from "./ModelSwitches";
import { CommandLine, ProviderConnectionCard, SettingsPage, SettingsSheet } from "./parts";

/** The AI providers: whether each CLI can be used, what to do when it can't, and its models. */
export function ProvidersSection() {
  const refresh = useAi((s) => s.refresh);

  // Look again on opening, and whenever the window comes back (the user may have signed in or out
  // elsewhere). Before the first paint, which would say that the checks failed.
  useLayoutEffect(() => {
    const look = () => PROVIDER_IDS.forEach((id) => void refresh(id));
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [refresh]);

  return (
    <SettingsPage title="Providers" lead="Chats run through these CLIs, with your own subscriptions.">
      {PROVIDER_IDS.map((id) => (
        <ProviderCard key={id} provider={id} />
      ))}
    </SettingsPage>
  );
}

function ProviderCard({ provider }: { provider: Provider }) {
  const { name, lead, signInCommand } = PROVIDERS[provider];
  const { status, checking, signIn: flow } = useAi((s) => s.providers[provider]);
  const listed = useAi((s) => s.models.some((m) => m.provider === provider));
  const refresh = useAi((s) => s.refresh);
  const signIn = useAi((s) => s.signIn);
  const cancelSignIn = useAi((s) => s.cancelSignIn);
  const signOut = useAi((s) => s.signOut);
  const [disconnecting, setDisconnecting] = useState(false);
  /** What the second dialog shows. */
  const [sheet, setSheet] = useState<"connect" | "models" | null>(null);
  const closeSheet = () => setSheet(null);

  const state = status?.state ?? null;
  const connected = state === "connected";
  const waiting = state === "loggedOut" && flow.phase === "waiting";
  const inApp = signInCommand === null;
  const plan = planLabel(status?.plan ?? null);
  const error = !connected && flow.phase === "failed" ? flow.message : null;
  // The models of a CLI known not to be usable are not offered.
  const models = listed && state !== "loggedOut" && state !== "notInstalled";

  const disconnect = async () => {
    setDisconnecting(true);
    await signOut(provider);
    setDisconnecting(false);
  };

  return (
    <>
      <ProviderConnectionCard
        icon={<ProviderIcon provider={provider} size={20} />}
        name={name}
        tag={(connected && plan) || undefined}
        state={waiting ? "waiting" : state}
        checking={checking}
        description={lead}
        account={connected ? [status?.account] : []}
        error={error}
        onRefresh={() => void refresh(provider)}
        // The app's own sign-in starts at once; what takes a command is in the second dialog.
        onConnect={() => (inApp && state === "loggedOut" ? void signIn(provider) : setSheet("connect"))}
        onCancel={() => cancelSignIn(provider)}
        onDisconnect={inApp && connected && status?.signedIn ? () => void disconnect() : undefined}
        disconnecting={disconnecting}
        extra={
          models && (
            <Button className="btn btn-sm" onClick={() => setSheet("models")}>
              Models
            </Button>
          )
        }
      >
        {status?.detail && status.detail !== error && <span>{status.detail}</span>}
      </ProviderConnectionCard>

      {sheet === "connect" && (
        <SettingsSheet title={`Connect ${name}`} onClose={closeSheet}>
          {(close) => <Commands provider={provider} close={close} />}
        </SettingsSheet>
      )}
      {sheet === "models" && <ModelsSheet provider={provider} onClose={closeSheet} />}
    </>
  );
}

/** What to run in a terminal to install a CLI or sign it in. */
function Commands({ provider, close }: { provider: Provider; close: () => void }) {
  const { install, signInCommand } = PROVIDERS[provider];
  const { status, checking } = useAi((s) => s.providers[provider]);
  const refresh = useAi((s) => s.refresh);
  const state = status?.state;
  const missing = state === "notInstalled";
  // Connected, or installed and the card has a button to sign in: nothing is left to run.
  const done = state === "connected" || (state === "loggedOut" && signInCommand === null);

  useEffect(() => {
    if (done) close();
  }, [done, close]);

  return (
    <>
      {status?.detail && <span>{status.detail}</span>}
      {(missing || signInCommand === null) && (
        <div className="settings-sheet-group">
          <span>Run this in a terminal to install it.</span>
          <CommandLine command={install} />
        </div>
      )}
      {signInCommand !== null && (
        <div className="settings-sheet-group">
          <span>{missing ? "Then sign in:" : "Run this in a terminal to sign in."}</span>
          <CommandLine command={signInCommand} />
        </div>
      )}
      <div className="settings-actions">
        <Button className="btn" busy={checking} onClick={() => void refresh(provider)}>
          Check again
        </Button>
      </div>
    </>
  );
}
