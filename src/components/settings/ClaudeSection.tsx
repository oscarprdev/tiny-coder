import { useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { ClaudeIcon } from "../ui/ClaudeIcon";
import { Spinner } from "../ui/Spinner";
import type { ClaudeStatus } from "../../lib/types";
import { planLabel, useAi } from "../../store/ai";
import { IconButton } from "../ui/IconButton";
import { ModelSwitches } from "./ModelSwitches";

export function ClaudeSection() {
  const status = useAi((s) => s.status);
  const checking = useAi((s) => s.checking);
  const refresh = useAi((s) => s.refresh);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const view = describe(status);

  return (
    <section className="settings-section">
      <h2>Claude Code</h2>
      <p className="settings-lead">Chats run through the Claude Code on this Mac, using your own subscription.</p>

      <div className="settings-card is-column provider-card">
        <div className="settings-card-row">
          <ClaudeIcon size={18} />
          <span className="settings-card-title">Claude Code</span>
          <span className={`status-pill is-${view.tone}`}>{checking && !status ? "Checking…" : view.label}</span>
          <IconButton label="Refresh status" disabled={checking} onClick={() => void refresh()}>
            {checking ? <Spinner size={15} /> : <RefreshCw size={15} />}
          </IconButton>
        </div>
        <div className="provider-body">
          <span className="text-3">{view.detail}</span>
        </div>
      </div>

      <ModelSwitches provider="claude" />
    </section>
  );
}

function describe(status: ClaudeStatus | null): { label: string; detail: string; tone: "on" | "off" | "idle" } {
  if (!status) return { label: "Checking…", detail: "Looking for Claude Code", tone: "idle" };
  switch (status.state) {
    case "connected": {
      const plan = planLabel(status.plan);
      return {
        label: "Connected",
        detail: [status.email, plan && `${plan} plan`].filter(Boolean).join(" · ") || "Signed in",
        tone: "on",
      };
    }
    case "loggedOut":
      return { label: "Not connected", detail: "Run `claude login` in a terminal, then refresh.", tone: "off" };
    case "notInstalled":
      return { label: "Not installed", detail: "Install Claude Code, run `claude login`, then refresh.", tone: "off" };
  }
}
