import { useEffect } from "react";
import { planLabel, useAi } from "../../store/ai";
import { ClaudeIcon } from "../ui/ClaudeIcon";
import { ModelSwitches } from "./ModelSwitches";
import { CommandLine, ConnectorCard, SettingsPage } from "./parts";

export function ClaudeSection() {
  const status = useAi((s) => s.status);
  const checking = useAi((s) => s.checking);
  const refresh = useAi((s) => s.refresh);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const connected = status?.state === "connected";
  const plan = connected && planLabel(status.plan);

  return (
    <SettingsPage title="Claude Code" lead="Chats run through the Claude Code on this Mac, using your own subscription.">
      <ConnectorCard
        icon={<ClaudeIcon size={18} />}
        name="Claude Code"
        state={status?.state ?? null}
        checking={checking}
        detail={connected ? [status.email, plan && `${plan} plan`].filter(Boolean).join(" · ") : null}
        onRefresh={() => void refresh()}
      >
        {status && !connected && (
          <>
            <span>
              {status.state === "notInstalled"
                ? "Install Claude Code, run this in a terminal to sign in, then refresh."
                : "Run this in a terminal to sign in, then refresh."}
            </span>
            <CommandLine command="claude auth login" />
          </>
        )}
      </ConnectorCard>

      <ModelSwitches provider="claude" />
    </SettingsPage>
  );
}
