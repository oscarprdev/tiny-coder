import { useEffect } from "react";
import { Settings2 } from "lucide-react";
import { useBots } from "../../store/bots";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ScopedChat } from "../chat/Chat";
import { ViewPanel } from "../panel/ViewPanel";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { ChatSkeleton } from "./ChatSkeleton";
import { WaitingMark } from "./WaitingMark";

const opened = (s: ReturnType<typeof useUi.getState>) => s.botsPanelOpen;

/** The Bots view's side panel: the chat of the bot picked in its column. */
export function BotsPanel() {
  const expanded = useUi((s) => s.botsExpanded);
  // A chat takes the focus and follows its thread, so it is only there with its view.
  const inView = useUi((s) => s.mainView === "bots");

  return (
    <ViewPanel
      view="bots"
      opened={opened}
      expanded={expanded}
      label="Bot chat"
      hideId="hide-bots-panel"
      className="bot-panel"
      head={<BotHead />}
    >
      <div className="panel-view">{inView && <BotChat />}</div>
    </ViewPanel>
  );
}

function usePickedBot() {
  const id = useUi((s) => s.botsPanelBot);
  return useBots((s) => s.list?.find((b) => b.id === id));
}

function BotHead() {
  const bot = usePickedBot();
  const openForm = useBots((s) => s.openForm);
  if (!bot) return null;
  return (
    <div className="bot-panel-head" data-tauri-drag-region>
      <span className="truncate" data-tauri-drag-region>
        {bot.name}
      </span>
      <IconButton
        label={`${bot.name} settings${bot.requests.length > 0 ? ", waiting for your answer" : ""}`}
        size="sm" onClick={() => openForm(bot.id)}>
        <Settings2 size={14} />
      </IconButton>
      {bot.requests.length > 0 && <WaitingMark />}
    </div>
  );
}

function BotChat() {
  const bot = usePickedBot();
  const loaded = useWorkspace((s) => s.loaded);
  const threadId = useWorkspace((s) => s.threads.find((t) => t.id === bot?.threadId)?.id);
  const error = useBots((s) => (bot ? s.errors[bot.id] : undefined));
  const loadChat = useBots((s) => s.loadChat);
  const openForm = useBots((s) => s.openForm);
  const id = bot?.id;
  const homeless = bot?.projects.length === 0;

  // Its chat may have gone with its project since it was picked.
  useEffect(() => {
    if (loaded && id && !threadId && !homeless) void loadChat(id);
  }, [loaded, id, threadId, homeless, loadChat]);

  if (!bot) return null;
  if (threadId) return <ScopedChat threadId={threadId} greeting={`What should ${bot.name} do?`} />;
  if (homeless) {
    return (
      <div className="bot-waiting">
        <p className="text-2">This bot has no projects</p>
        <button type="button" className="btn btn-sm" onClick={() => openForm(bot.id)}>
          Settings
        </button>
      </div>
    );
  }
  return error ? <ReadError message={error} onRetry={() => void loadChat(bot.id)} /> : <ChatSkeleton />;
}
