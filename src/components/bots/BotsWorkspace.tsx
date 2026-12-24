import { useCallback, useEffect } from "react";
import { Settings2 } from "lucide-react";
import { ORCHESTRATOR } from "../../lib/bots";
import { openOrchestrator } from "../../lib/commands";
import { toolModel } from "../../lib/models";
import { PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import { useAi } from "../../store/ai";
import { useBots } from "../../store/bots";
import { connected, useModels } from "../../store/models";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ScopedChat } from "../chat/Chat";
import { OverviewButtons, OverviewSlot } from "../chat/OverviewParts";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { BotsOverview } from "./BotsOverview";
import { ChatSkeleton } from "./ChatSkeleton";
import { WaitingMark } from "./WaitingMark";

/** The main view of the bots, a peer of the chat: the orchestrator's, with the bots in a column. */
export function BotsWorkspace() {
  const panelOpen = useUi((s) => s.botsPanelOpen);
  const picked = useUi((s) => s.botsPanelBot !== null);

  return (
    <main className="chat">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        <div className="chat-title" data-tauri-drag-region>
          <span data-tauri-drag-region>Bots</span>
        </div>
        <div className="flex-1" data-tauri-drag-region />
        <OrchestratorSettings />
        {/* With no bot picked there is no panel to show. */}
        <OverviewButtons panelOpen={panelOpen || !picked} />
      </header>
      <div className="chat-body">
        <Orchestrator />
        <OverviewSlot>
          <BotsOverview />
        </OverviewSlot>
      </div>
    </main>
  );
}

function OrchestratorSettings() {
  const made = useBots((s) => s.list?.some((b) => b.id === ORCHESTRATOR) ?? false);
  const waiting = useBots((s) => s.list?.some((b) => b.id === ORCHESTRATOR && b.requests.length > 0) ?? false);
  const openForm = useBots((s) => s.openForm);
  if (!made) return null;
  return (
    <div className="pill-group">
      {waiting && <WaitingMark />}
      <IconButton
        label={`Orchestrator settings${waiting ? ", waiting for your answer" : ""}`}
        onClick={() => openForm(ORCHESTRATOR)}>
        <Settings2 size={16} />
      </IconButton>
    </div>
  );
}

/** The model the orchestrator is made with: see `toolModel`. Undefined also until the providers are checked. */
function useStartingToolModel(): string | null | undefined {
  const last = useUi((s) => s.lastModel);
  const overrides = useModels((s) => s.overrides);
  return useAi((s) => {
    // An unchecked one counts as connected, and the orchestrator is saved with what is picked here.
    // One whose check failed is not waited for: the view would never show.
    const unchecked = PROVIDER_IDS.some((id) => PROVIDERS[id].mcp && !s.providers[id].status && s.providers[id].checking);
    if (s.models.length === 0 || unchecked) return undefined;
    return toolModel(null, last, s.models, overrides, connected(s.providers));
  });
}

function Orchestrator() {
  const listed = useBots((s) => s.list !== null);
  const made = useBots((s) => s.list?.some((b) => b.id === ORCHESTRATOR) ?? false);
  const chat = useBots((s) => s.list?.find((b) => b.id === ORCHESTRATOR)?.threadId);
  const threadId = useWorkspace((s) => s.threads.find((t) => t.id === chat)?.id);
  const loaded = useWorkspace((s) => s.loaded);
  const listError = useBots((s) => s.error);
  const error = useBots((s) => s.errors[ORCHESTRATOR]);
  const load = useBots((s) => s.load);
  const loadChat = useBots((s) => s.loadChat);
  const openSettings = useUi((s) => s.openSettings);
  const model = useStartingToolModel();
  // Model and effort only count the first time.
  const ready = loaded && listed && (made || typeof model === "string");

  const open = useCallback(() => {
    const effort = useUi.getState().lastEffort;
    void loadChat(ORCHESTRATOR, () => openOrchestrator(model ?? "", effort));
  }, [loadChat, model]);

  useEffect(() => {
    if (ready && !threadId) open();
    // Not on `open`: another model must not ask again for one that failed.
  }, [ready, threadId]);

  if (threadId) return <ScopedChat threadId={threadId} greeting="What should your bots do?" />;
  if (!listed && listError) return <ReadError message={listError} onRetry={() => void load()} />;
  if (error) return <ReadError message={error} onRetry={open} />;
  if (listed && !made && model === null) {
    return (
      <div className="bot-waiting">
        <p className="text-2">Bots need Claude Code or OpenAI</p>
        <button type="button" className="btn btn-sm" onClick={() => openSettings("providers")}>
          Connect
        </button>
      </div>
    );
  }
  return <ChatSkeleton />;
}
