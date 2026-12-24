import { create } from "zustand";
import type { Message, ToolStep, TurnEvent } from "../lib/types";

/** What the running turn of a thread has done so far. The saved messages replace it when it ends. */
export interface LiveTurn {
  startedAt: number;
  /** Finished text blocks and steps, in order. */
  messages: Message[];
  /** The text block being written. */
  draft: string;
  /** Why nothing is coming right now ("Retrying (2 of 10)"); gone with the next event. */
  notice: string | null;
  /** Of a parallel run: its process stands still. */
  paused: boolean;
  /** Of a parallel run: it was told to stop, and is not over yet. */
  stopping: boolean;
}

/**
 * The running turns, by thread, and the messages running in parallel, by run id. Apart from the workspace store because they change many times a
 * second and only the open chat reads them: the sidebar must not wake up for every word.
 */
export const useLive = create<{ turns: Record<string, LiveTurn> }>(() => ({ turns: {} }));

/** Events are applied together this often: smooth to read, and one render for a burst of words. */
const FLUSH_MS = 40;

/** Events waiting for the next flush, per running turn. */
const queues = new Map<string, TurnEvent[]>();

let seq = 0;

export function beginTurn(threadId: string, startedAt = Date.now()) {
  queues.set(threadId, []);
  const turn: LiveTurn = { startedAt, messages: [], draft: "", notice: null, paused: false, stopping: false };
  useLive.setState((s) => ({ turns: { ...s.turns, [threadId]: turn } }));
}

export function endTurn(threadId: string) {
  queues.delete(threadId);
  useLive.setState((s) => {
    const { [threadId]: _ended, ...turns } = s.turns;
    return { turns };
  });
}

/** What the user asked of a running turn or run. Nothing once it is over. */
export function markTurn(id: string, mark: Partial<Pick<LiveTurn, "paused" | "stopping">>) {
  useLive.setState((s) => {
    const turn = s.turns[id];
    return turn ? { turns: { ...s.turns, [id]: { ...turn, ...mark } } } : s;
  });
}

export function pushTurnEvent(threadId: string, event: TurnEvent) {
  const queue = queues.get(threadId);
  if (!queue) return; // arrived after the turn ended
  queue.push(event);
  if (queue.length > 1) return; // a flush is already on its way
  window.setTimeout(() => {
    if (queues.get(threadId) !== queue) return;
    const events = queue.splice(0);
    useLive.setState((s) => {
      const turn = s.turns[threadId];
      return turn ? { turns: { ...s.turns, [threadId]: events.reduce(applyEvent, turn) } } : s;
    });
  }, FLUSH_MS);
}

function liveMessage(fields: Pick<Message, "role" | "text" | "step">): Message {
  return { id: `live-${++seq}`, createdAt: Date.now(), references: [], attachments: [], ...fields };
}

function patchStep(messages: Message[], id: string, patch: Partial<ToolStep>): Message[] {
  return messages.map((m) => (m.step?.id === id ? { ...m, step: { ...m.step, ...patch } } : m));
}

function applyEvent(turn: LiveTurn, event: TurnEvent): LiveTurn {
  const next = { ...turn, notice: null };
  switch (event.kind) {
    case "reset":
      return { ...next, draft: "" };
    case "delta":
      return { ...next, draft: turn.draft ? turn.draft + event.text : event.text.trimStart() };
    case "text":
      return { ...next, draft: "", messages: [...turn.messages, liveMessage({ role: "assistant", text: event.text })] };
    case "step":
      return { ...next, messages: [...turn.messages, liveMessage({ role: "step", text: "", step: event.step })] };
    case "stepResult": {
      const { id, output, isError, durationMs } = event;
      return { ...next, messages: patchStep(turn.messages, id, { output, isError, ...(durationMs != null && { durationMs }) }) };
    }
    case "stepProgress":
      return { ...next, messages: patchStep(turn.messages, event.id, { progress: event.progress }) };
    case "tasks": {
      // One checklist per turn, as Rust saves it.
      if (turn.messages.some((m) => m.step?.tasks)) {
        return { ...next, messages: turn.messages.map((m) => (m.step?.tasks ? { ...m, step: { ...m.step, tasks: event.tasks } } : m)) };
      }
      const step: ToolStep = { id: "tasks", kind: "other", name: "Tasks", target: "", output: "", isError: false, tasks: event.tasks };
      return { ...next, messages: [...turn.messages, liveMessage({ role: "step", text: "", step })] };
    }
    case "notice":
      return { ...turn, notice: event.text };
  }
}
