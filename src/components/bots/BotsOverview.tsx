import { useState } from "react";
import { Plus, Settings2, Trash2 } from "lucide-react";
import { eventText, ORCHESTRATOR } from "../../lib/bots";
import type { ActivityEvent, Bot } from "../../lib/types";
import { useBots } from "../../store/bots";
import { useForge } from "../../store/forge";
import { useUi } from "../../store/ui";
import { isWorking, useWorkspace } from "../../store/workspace";
import { useRowTooltip } from "../sidebar/useRowTooltip";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { useMoreMenu } from "../ui/MoreMenu";
import { ReadError } from "../ui/ReadError";
import { Loading, Skeleton } from "../ui/Skeleton";
import { StatusMark } from "../ui/StatusMark";
import { WaitingMark } from "./WaitingMark";

/** The column beside the orchestrator's chat: the bots, each opening its own in the panel. */
export function BotsOverview() {
  const openForm = useBots((s) => s.openForm);

  return (
    <aside className="overview" aria-label="Bots">
      <div className="overview-title bots-title">
        <span>Bots</span>
        <IconButton label="New bot" size="sm" onClick={() => openForm(null)}>
          <Plus size={14} />
        </IconButton>
      </div>
      <Rows />
    </aside>
  );
}

function Rows() {
  const list = useBots((s) => s.list);
  const error = useBots((s) => s.error);
  const load = useBots((s) => s.load);
  const removing = useBots((s) => s.removing);

  if (list === null) {
    if (error) return <ReadError message={error} onRetry={() => void load()} />;
    return (
      <Loading label="Loading bots" className="list-section">
        {[90, 120].map((width) => (
          <div key={width} className="overview-row">
            <Skeleton width={width} />
          </div>
        ))}
      </Loading>
    );
  }
  const bots = list.filter((b) => b.id !== ORCHESTRATOR && !removing.includes(b.id));
  if (bots.length === 0) return <p className="bots-empty">No bots yet. Ask for one, or create it.</p>;
  return (
    <HoverList>
      <ul className="bot-list list-section" data-focus-area>
        {bots.map((bot) => (
          <BotRow key={bot.id} bot={bot} />
        ))}
      </ul>
    </HoverList>
  );
}

function BotRow({ bot }: { bot: Bot }) {
  const { id, name, projects, requests } = bot;
  const open = useBots((s) => s.open);
  const openForm = useBots((s) => s.openForm);
  const remove = useBots((s) => s.remove);
  const on = useUi((s) => s.botsPanelOpen && s.botsPanelBot === id);
  // Its chat carries its id too.
  const working = useWorkspace((s) => s.threads.some((t) => t.botId === id && isWorking(s, t.id)));
  const event = useBots((s) =>
    projects.reduce<ActivityEvent | undefined>((last, { projectId }) => {
      const next = s.latest[projectId];
      return next && (!last || next.id > last.id) ? next : last;
    }, undefined),
  );
  const forge = useForge(event?.projectId ?? "");
  const tip = useRowTooltip(event ? `${eventText(event.kind, forge)} · ${event.title}` : null, false);
  const [deleting, setDeleting] = useState(false);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<Settings2 size={14} />} label="Settings" onSelect={pick(() => openForm(id))} />
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(() => setDeleting(true))} />
    </>
  ));

  return (
    <li className={`bot-row hover-item${on ? " is-on" : ""}`} onContextMenu={onContextMenu} {...tip.row}>
      <button type="button" className="bot-row-open" aria-current={on || undefined} onClick={() => void open(id)}>
        <span className="truncate">{name}</span>
        {working && <StatusMark tone="none" size={14} label="Working" running />}
        {requests.length > 0 && <WaitingMark />}
      </button>
      <span className="bot-row-actions" {...tip.actions}>
        <IconButton label={`${name} settings`} size="sm" onClick={() => openForm(id)}>
          <Settings2 size={14} />
        </IconButton>
        {more}
      </span>
      {tip.tooltip}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${name}?`}
          body="Its chat is deleted. Threads and automations it made stay."
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            setDeleting(false);
            void remove(id);
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </li>
  );
}
