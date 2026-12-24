import { useEffect, useRef } from "react";
import { pickIsland } from "../../lib/islandView";
import type { Asker } from "../../lib/questions";
import type { ChatItem } from "../../lib/turns";
import type { Message, ThreadSummary } from "../../lib/types";
import { useLeave } from "../../lib/useLeave";
import { useAgentWindow } from "../../store/agentWindow";
import { useWorkspace } from "../../store/workspace";
import { ActionIsland } from "./ActionIsland";
import type { IslandView } from "./islandTypes";
import { useAgentView } from "./useAgentView";
import { useFreshView } from "./useFreshView";
import { useGitView } from "./useGitView";
import { useQuestionView } from "./useQuestionView";

interface IslandDockProps {
  thread: ThreadSummary;
  /** Its folder: a project or a worktree id. */
  rootId: string;
  /** The thread's saved messages, grouped. */
  items: ChatItem[];
  /** The same, once there is an answer to act on. */
  messages: Message[] | null;
  /** A turn is running. */
  live: boolean;
  /** The messages running in parallel. */
  runs: string[];
  /** The questions waiting and not dismissed, the oldest first. */
  askers: Asker[];
}

/**
 * The one island over the composer. Every use of it is a view of the same element, so going from
 * one to another is that element changing size. Mounted once per thread.
 */
export function IslandDock({ thread, rootId, items, messages, live, runs, askers }: IslandDockProps) {
  const close = useAgentWindow((s) => s.close);
  // Changing thread closes the sub-agent.
  useEffect(() => close, [close]);

  const working = live || runs.length > 0;
  const quiet = !working && askers.length === 0;
  const agents = useAgentView(thread.id, items, live, runs);
  const question = useQuestionView(thread.id, askers, agents);
  // In an empty thread the island hangs under a centred composer: no room for a form asked from elsewhere.
  const docked = items.length > 0;
  const git = useGitView({ rootId, thread, messages, quiet, docked, covered: agents.panel !== null });
  const fresh = useFreshView(rootId, thread.projectId);

  const { chip, covered } = pickIsland({
    opened: agents.panel !== null,
    asking: askers.length > 0,
    working,
    agents: agents.working !== null,
    git: git !== null,
    merged: fresh !== null,
  });
  const views = { agent: agents.bare, question, agents: agents.working, git, fresh };
  const under = chip ? views[chip] : null;
  const view = under && covered ? { ...under, panel: agents.panel ?? undefined } : under;

  // For when the island goes with the thread, while a sub-agent is open.
  const backdrop = useRef<HTMLDivElement>(null);
  useLeave(backdrop);

  return (
    <>
      {/* Always mounted, to fade both ways. */}
      <div ref={backdrop} className={`agent-backdrop${covered ? " is-open" : ""}`} aria-hidden onClick={close} />
      {view && <Dock threadId={thread.id} view={view} />}
    </>
  );
}

/** Mounted only while there is something to show, so it shrinks into its chip and fades as it goes. */
function Dock({ threadId, view }: { threadId: string; view: IslandView }) {
  const dock = useRef<HTMLDivElement>(null);
  // Another thread opening takes it at once: no bubble over that one.
  useLeave(dock, () => useWorkspace.getState().activeThreadId === threadId);
  return (
    <div ref={dock} className="agent-dock">
      <ActionIsland view={view} />
    </div>
  );
}
