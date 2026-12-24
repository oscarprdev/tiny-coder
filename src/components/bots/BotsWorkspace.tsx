import { useRef, useState, type CSSProperties } from "react";
import { Bot as BotIcon, SquarePen, Trash2 } from "lucide-react";
import { eventText } from "../../lib/bots";
import { markOf } from "../../lib/providers";
import type { ActivityEvent, Bot } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useBots } from "../../store/bots";
import { useForge } from "../../store/forge";
import { isWorking, useWorkspace } from "../../store/workspace";
import { ProjectChip } from "../automations/ProjectChip";
import { HiddenSidebarButtons } from "../sidebar/HiddenSidebarButtons";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { FadeScroll } from "../ui/FadeScroll";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { useMoreMenu } from "../ui/MoreMenu";
import { ProviderIcon } from "../ui/ProviderIcon";
import { ReadError } from "../ui/ReadError";
import { Loading, Skeleton } from "../ui/Skeleton";
import { StatusMark } from "../ui/StatusMark";

/** The main view of the bots, a peer of the chat. */
export function BotsWorkspace() {
  const openForm = useBots((s) => s.openForm);
  const scroller = useRef<HTMLDivElement>(null);

  return (
    <main className="automations">
      <header className="chat-topbar" data-tauri-drag-region>
        <HiddenSidebarButtons />
        <div className="chat-title" data-tauri-drag-region>
          <span data-tauri-drag-region>Bots</span>
        </div>
        <div className="flex-1" data-tauri-drag-region />
      </header>
      <div className="chat-body">
        <FadeScroll scroller={scroller} className="automations-scroll" padding={32} top={0}>
          <div className="automations-column">
            <header className="automations-head">
              <div>
                <h1>Your bots</h1>
                <p>Agents that act in your projects, as far as you let them.</p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => openForm(null)}>
                New bot
              </button>
            </header>
            <section className="bot-gallery" aria-label="Bots" data-focus-area>
              <Cards />
            </section>
          </div>
        </FadeScroll>
      </div>
    </main>
  );
}

function Cards() {
  const list = useBots((s) => s.list);
  const error = useBots((s) => s.error);
  const load = useBots((s) => s.load);
  const openForm = useBots((s) => s.openForm);
  // Their projects name the chips.
  const loaded = useWorkspace((s) => s.loaded);

  if (list === null || !loaded) {
    return error ? <ReadError message={error} onRetry={() => void load()} /> : <Waiting />;
  }
  if (list.length === 0) {
    return (
      <div className="gallery-empty">
        <p className="text-2">No bots yet</p>
        <button type="button" className="btn btn-sm" onClick={() => openForm(null)}>
          New bot
        </button>
      </div>
    );
  }
  return (
    <ul className="gallery-grid">
      {list.map((bot, index) => (
        <BotCard key={bot.id} bot={bot} index={index} />
      ))}
    </ul>
  );
}

function Waiting() {
  return (
    <Loading label="Loading bots" className="gallery-grid">
      {[120, 160].map((width) => (
        <div key={width} className="gallery-card">
          <span className="gallery-open skeleton-line">
            <Skeleton width={width} />
          </span>
          <span className="gallery-about skeleton-line">
            <Skeleton width={width + 60} />
          </span>
          <span className="gallery-foot">
            <Skeleton width={70} height={20} round />
            <Skeleton width={80} />
          </span>
          <span className="bot-event" />
        </div>
      ))}
    </Loading>
  );
}

function BotCard({ bot, index }: { bot: Bot; index: number }) {
  const { id, name, instructions, model, projects } = bot;
  const open = useBots((s) => s.open);
  const openForm = useBots((s) => s.openForm);
  const remove = useBots((s) => s.remove);
  const info = useAi((s) => s.models.find((m) => m.id === model));
  // Its chat carries its id too.
  const working = useWorkspace((s) => s.threads.some((t) => t.botId === id && isWorking(s, t.id)));
  const event = useBots((s) =>
    projects.reduce<ActivityEvent | undefined>((last, { projectId }) => {
      const next = s.latest[projectId];
      return next && (!last || next.id > last.id) ? next : last;
    }, undefined),
  );
  const [deleting, setDeleting] = useState(false);
  const { onContextMenu, more } = useMoreMenu((pick) => (
    <>
      <MenuItem icon={<BotIcon size={14} />} label="Open" onSelect={pick(() => void open(id))} />
      <MenuItem icon={<SquarePen size={14} />} label="Edit" onSelect={pick(() => openForm(id))} />
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(() => setDeleting(true))} />
    </>
  ));
  const mark = markOf(model);

  return (
    <li className="gallery-card" style={{ "--i": index } as CSSProperties} onContextMenu={onContextMenu}>
      {/* Its hit area is the whole card; what has its own lies over it. */}
      <button type="button" className="gallery-open" onClick={() => void open(id)}>
        <span className="truncate">{name}</span>
        {working && <StatusMark tone="none" label="Working" running />}
      </button>
      <span className="gallery-about truncate">{instructions}</span>
      <span className="gallery-foot">
        {projects.length > 0 && (
          <span className="gallery-places" onClick={() => void open(id)}>
            <ProjectChip folders={projects.map(({ projectId }) => ({ projectId, worktreeId: null }))} />
          </span>
        )}
        <span className="automation-model">
          {mark && <ProviderIcon provider={mark} size={12} />}
          <span className="truncate">{info?.name ?? model.replace(/^[a-z]*:/, "")}</span>
        </span>
      </span>
      {/* There with no event too, so cards are all as tall. */}
      <span className="bot-event truncate">{event && <LastEvent event={event} />}</span>
      <span className="gallery-corner">{more}</span>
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

function LastEvent({ event }: { event: ActivityEvent }) {
  const forge = useForge(event.projectId);
  return (
    <>
      {eventText(event.kind, forge)} · {event.title}
    </>
  );
}
