import { createContext, useContext } from "react";
import { create } from "zustand";
import * as api from "../lib/commands";
import { toAppError } from "../lib/ipc";
import {
  hold,
  holdAll,
  markSending,
  MAX_ATTACHMENTS,
  MAX_REFERENCES,
  mergeDraft,
  putBack,
  shownMessage,
  stillQueued,
  whenOver,
  type QueuedMessage,
} from "../lib/messageQueue";
import { isBotChat } from "../lib/bots";
import { once } from "../lib/once";
import { omit } from "../lib/omit";
import { hasProvider, providerOf, PROVIDERS } from "../lib/providers";
import { mergeSaved, replaceInPlace } from "../lib/threadMessages";
import type {
  AttachmentInfo,
  CodeSelection,
  CommentSelection,
  Message,
  Permission,
  Project,
  Root,
  ThreadSummary,
  Worktree,
} from "../lib/types";
import { useAi } from "./ai";
import { useComposerDrafts } from "./composerDrafts";
import { useBots } from "./bots";
import { useGit } from "./git";
import { beginTurn, endTurn, markTurn, pushTurnEvent, useLive } from "./live";
import { modelFor } from "./models";
import { reportError, useToasts } from "./toasts";
import { useOrder } from "./order";
import { forgetDrafts } from "./pullDrafts";
import { usePulls } from "./pulls";
import { useSkills } from "./skills";
import { useReferences } from "./references";
import { useUi } from "./ui";

/** Where a new thread goes: a project folder, or one of its worktrees. */
export interface ThreadTarget {
  projectId: string;
  worktreeId?: string | null;
}

interface WorkspaceState {
  loaded: boolean;
  projects: Project[];
  worktrees: Worktree[];
  threads: ThreadSummary[];
  activeProjectId: string | null;
  /** Null while the project folder itself is active. */
  activeWorktreeId: string | null;
  activeThreadId: string | null;
  /** Open sidebar groups: projects (closed by default), worktrees (open by default). */
  expanded: Record<string, boolean>;
  messages: Record<string, Message[]>;
  /** The thread's own agent is on a turn. What it runs in parallel is in `runs`; see `isWorking`. */
  sending: Record<string, boolean>;
  /** The parallel runs at work in each thread, by the id their messages carry (`Message.run`). */
  runs: Record<string, string[]>;
  /** Messages sent while the thread's turn was running, in order. They wait for its end, or for the user. */
  queued: Record<string, QueuedMessage[]>;
  /** Threads being cleaned or removed, by how many such actions are at it: nothing starts in them; see `isSettling`. */
  settling: Record<string, number>;
  /** A turn ended and the thread has not been opened or sent to since: the sidebar shows a tick. */
  finished: Record<string, boolean>;

  load: () => Promise<void>;
  /** Asks for a folder and makes it the active project, null when none was picked. Shows its threads unless told not to. */
  openProject: (options?: { show?: boolean }) => Promise<Project | null>;
  removeProject: (projectId: string) => Promise<void>;
  selectProject: (projectId: string) => void;
  toggleProject: (projectId: string) => void;
  toggleGroup: (key: string) => void;
  selectWorktree: (worktreeId: string) => void;
  createWorktree: (projectId: string, name: string) => Promise<Worktree | null>;
  removeWorktree: (worktreeId: string, force: boolean) => Promise<"removed" | "needsForce" | "failed">;
  renameBranch: (projectId: string, from: string, to: string) => Promise<boolean>;
  /** Creates a thread and opens it. Its side panel starts closed; `keepLayout` keeps the one on screen, in the same folder. */
  createThread: (target?: ThreadTarget, options?: { takeover?: api.Takeover; keepLayout?: boolean }) => Promise<ThreadSummary | null>;
  /** Opens a thread. Its folder keeps the branch it has checked out. */
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  /** Deletes an automation and the threads it made. Throws, for its store to report. */
  deleteAutomation: (automationId: string) => Promise<void>;
  setThreadModel: (threadId: string, model: string) => Promise<void>;
  setThreadEffort: (threadId: string, effort: string) => Promise<void>;
  setThreadPermission: (threadId: string, permission: Permission) => Promise<void>;
  /** Stops the thread's running turn, and holds what is queued. The reply so far stays in the chat. */
  stopTurn: (threadId: string) => Promise<void>;
  /** Stops one parallel run of the thread. */
  stopRun: (threadId: string, run: string) => Promise<void>;
  /** Freezes a parallel run, or lets it go on. */
  pauseRun: (threadId: string, run: string, paused: boolean) => Promise<void>;
  /** Sends to the open thread, or to `to`. While its turn runs the message is queued, and that counts as sent. */
  sendMessage: (
    text: string,
    attachments?: AttachmentInfo[],
    references?: CodeSelection[],
    comments?: CommentSelection[],
    /** Runs once the message is known to be saved, which may be long before the turn ends. */
    onSaved?: () => void,
    to?: string,
  ) => Promise<boolean>;
  /** Stops the running turn and sends this queued message; the others stay queued. */
  sendNow: (threadId: string, messageId: string) => Promise<void>;
  /** Gives a queued message to a second agent, which works next to the thread's turn like a sub-agent. */
  runInParallel: (threadId: string, messageId: string) => Promise<void>;
  removeQueued: (threadId: string, messageId: string) => void;
  /** Takes a queued message back to the thread's composer, ahead of what is there, to change it. */
  updateQueued: (threadId: string, messageId: string) => void;
  /** Moves a queued message to a new thread in the same folder, and sends it there as it would have gone here. */
  queuedToNewThread: (threadId: string, messageId: string) => Promise<void>;
  /** The `clean` command: stops the turn, then empties the thread and forgets its session. */
  cleanThread: (threadId: string) => Promise<void>;
  /** The `summarize` command: runs `/compact` in the thread's session. */
  summarizeThread: (threadId: string) => Promise<void>;
}

/** The turn running per thread, and each parallel run by its id: over once its messages are in the store. */
const inflight = new Map<string, Promise<void>>();
/** Threads whose running turn the user stopped. */
const stopped = new Set<string>();
/** How many wait for a thread's turn to end to start the next one themselves. */
const waiting = new Map<string, number>();
/** How long a turn told to stop may go on before it is told again: the first time it may not have been there yet. */
const STOP_AGAIN = 1500;

/** Registers a turn or a run; the function returned ends it. */
function track(key: string): () => void {
  let done = () => {};
  const turn = new Promise<void>((resolve) => (done = resolve));
  inflight.set(key, turn);
  return () => {
    if (inflight.get(key) === turn) inflight.delete(key);
    done();
  };
}

/** Whether an agent works in the thread: on its turn, or on a message run in parallel. */
export function isWorking(s: Pick<WorkspaceState, "sending" | "runs">, threadId: string): boolean {
  return Boolean(s.sending[threadId]) || (s.runs[threadId]?.length ?? 0) > 0;
}

function setQueue(threadId: string, change: (queue: QueuedMessage[]) => QueuedMessage[]) {
  useWorkspace.setState((s) => {
    const queue = change(s.queued[threadId] ?? []);
    return { queued: queue.length > 0 ? { ...s.queued, [threadId]: queue } : omit(s.queued, [threadId]) };
  });
}

/** Whether the thread is being cleaned or removed: no agent may start in it. */
export function isSettling(s: Pick<WorkspaceState, "settling">, threadId: string): boolean {
  return Boolean(s.settling[threadId]);
}

const settlingNow = (threadId: string) => isSettling(useWorkspace.getState(), threadId);

/** Stops the thread's own turn, or its parallel run `run`, and waits until what it did is saved. */
async function stopAndWait(threadId: string, run: string | null = null) {
  const turn = inflight.get(run ?? threadId);
  if (!turn) return;
  // Stopping lets a paused run go on, to end.
  if (run) markTurn(run, { paused: false, stopping: true });
  let over = false;
  void turn.then(() => (over = true));
  while (!over) {
    try {
      await api.stopTurn(threadId, run);
    } catch (e) {
      reportError(e);
      return turn;
    }
    await Promise.race([turn, new Promise((resolve) => window.setTimeout(resolve, STOP_AGAIN))]);
  }
}

/**
 * Stops the thread's own turn and runs `start`, which starts another in its place; its parallel
 * runs go on, and what is queued goes on after that one. A thread being cleaned or removed
 * meanwhile starts nothing.
 */
async function takeTurn(threadId: string, start: () => Promise<void>) {
  waiting.set(threadId, (waiting.get(threadId) ?? 0) + 1);
  try {
    // Again when another got there first.
    while (inflight.has(threadId) && !settlingNow(threadId)) await stopAndWait(threadId);
  } finally {
    const left = waiting.get(threadId)! - 1;
    if (left > 0) waiting.set(threadId, left);
    else waiting.delete(threadId);
  }
  if (!settlingNow(threadId)) await start();
}

/**
 * Cleans or removes threads: stops all that runs in them, waits until it is saved and then runs
 * `action`. Until that is over nothing starts in them. What is queued is held, in case it fails.
 */
async function settled<T>(threadIds: string[], action: () => Promise<T>): Promise<T> {
  const count = (by: number) =>
    useWorkspace.setState((s) => {
      const settling = { ...s.settling };
      for (const id of threadIds) {
        const left = (settling[id] ?? 0) + by;
        if (left > 0) settling[id] = left;
        else delete settling[id];
      }
      return { settling };
    });
  count(1);
  try {
    for (const id of threadIds) setQueue(id, holdAll);
    await Promise.all(
      threadIds.map(async (id) => {
        const runs = () => useWorkspace.getState().runs[id] ?? [];
        while (inflight.has(id) || runs().length > 0) {
          await Promise.all([stopAndWait(id), ...runs().map((run) => stopAndWait(id, run))]);
        }
      }),
    );
    return await action();
  } finally {
    count(-1);
  }
}

/** How a message to this thread runs: as its pickers say now. */
function turnSettings(threadId: string) {
  const thread = useWorkspace.getState().threads.find((t) => t.id === threadId);
  const { lastEffort, lastPermission } = useUi.getState();
  return {
    thread,
    model: modelFor(thread),
    effort: thread?.effort ?? lastEffort,
    permission: thread?.permission ?? lastPermission,
  };
}

function sendRequest(threadId: string, message: QueuedMessage): api.SendRequest {
  const { model, effort, permission } = turnSettings(threadId);
  const { text, attachments, references, comments } = message;
  return { threadId, text, model, effort, permission, attachmentIds: attachments.map((a) => a.id), references, comments };
}

/** The thread's own turn is over: sends what waited for it, and reads git when nothing else will. */
function afterTurn(threadId: string, completed: boolean) {
  const { queue, next } = whenOver(useWorkspace.getState().queued[threadId] ?? [], {
    completed,
    stopped: stopped.has(threadId),
    taken: waiting.has(threadId) || settlingNow(threadId),
  });
  setQueue(threadId, () => queue);
  if (next) void sendQueued(threadId, next);
  refreshIfWorking(threadId);
}

/** The buttons under the last reply read git as they show, but not while an agent still works. */
function refreshIfWorking(threadId: string) {
  const s = useWorkspace.getState();
  const thread = s.threads.find((t) => t.id === threadId);
  const root = thread && (thread.worktreeId ?? thread.projectId);
  if (root && root === activeRootId() && isWorking(s, threadId)) void useGit.getState().refresh(root);
}

/** Takes a message off the queue and sends it. One that could not be saved goes back and waits for the user. */
async function sendQueued(threadId: string, message: QueuedMessage) {
  setQueue(threadId, (queue) => queue.filter((m) => m.id !== message.id));
  if (!(await deliver(threadId, message))) requeue(threadId, message);
}

function requeue(threadId: string, message: QueuedMessage) {
  if (useWorkspace.getState().threads.some((t) => t.id === threadId)) setQueue(threadId, (queue) => putBack(queue, message));
}

/** Runs a turn of the thread's own agent, which must have none running. False when the message was not saved. */
async function deliver(id: string, message: QueuedMessage): Promise<boolean> {
  const set = useWorkspace.setState;
  // Rust saves the message before the agent runs: its first event says so.
  let reached = false;
  const markSaved = once(() => {
    reached = true;
    message.onSaved();
  });
  const request = sendRequest(id, message);
  const { model } = request;
  // Show the message at once; the saved copy replaces it when the turn ends.
  const pending: Message = { ...shownMessage(message), createdAt: Date.now() };
  // A thread whose last turn ran with another model shows the divider at once, as Rust will save it.
  const lastModel = turnSettings(id).thread?.turnModel;
  const switched: Message | null =
    lastModel && lastModel !== model
      ? {
          id: `${pending.id}-model`,
          role: "model",
          text: useAi.getState().models.find((m) => m.id === model)?.name ?? model,
          model,
          createdAt: Date.now(),
          references: [],
          attachments: [],
        }
      : null;
  const isPending = (m: Message) => m.id === pending.id || m.id === switched?.id;
  stopped.delete(id);
  set((s) => ({
    sending: { ...s.sending, [id]: true },
    finished: { ...s.finished, [id]: false },
    messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), ...(switched ? [switched] : []), pending] },
  }));
  beginTurn(id);
  const turnOver = track(id);
  let completed = false;
  try {
    const result = await api.sendMessage(request, (event) => {
      markSaved();
      pushTurnEvent(id, event);
    });
    markSaved();
    completed = result.completed;
    useUi.getState().touchModel(model);
    set((s) => {
      const shown = s.messages[id] ?? [];
      return {
        sending: { ...s.sending, [id]: false },
        finished: { ...s.finished, [id]: true },
        threads: upsertThread(s.threads, result.thread),
        messages: { ...s.messages, [id]: replaceInPlace(shown, isPending, result.messages) ?? shown },
      };
    });
    return true;
  } catch (e) {
    reportError(e);
    // The message may have been saved before the failure: the saved thread is the truth.
    const saved = await api.getThreadMessages(id).catch(() => null);
    const kept = reached || (saved?.some((m) => m.role === "user" && !m.run && m.createdAt >= pending.createdAt) ?? false);
    set((s) => {
      const shown = s.messages[id] ?? [];
      const messages = saved ? mergeSaved(saved, shown) : kept ? shown : shown.filter((m) => !isPending(m));
      return { sending: { ...s.sending, [id]: false }, messages: { ...s.messages, [id]: messages } };
    });
    // Saved: it stays in the chat, so the composer must not take the text back.
    if (kept) markSaved();
    return kept;
  } finally {
    endTurn(id);
    turnOver();
    afterTurn(id, completed);
  }
}

/** The turn of the `summarize` command. */
async function runSummary(threadId: string, model: string) {
  const set = useWorkspace.setState;
  const { effort, permission } = turnSettings(threadId);
  const pending: Message = {
    id: `pending-summary-${Date.now()}`,
    role: "summary",
    text: "Summarizing thread...",
    createdAt: Date.now(),
    references: [],
    attachments: [],
  };
  stopped.delete(threadId);
  set((s) => ({
    sending: { ...s.sending, [threadId]: true },
    finished: { ...s.finished, [threadId]: false },
    messages: { ...s.messages, [threadId]: [...(s.messages[threadId] ?? []), pending] },
  }));
  const turnOver = track(threadId);
  let completed = false;
  try {
    // The compact output is not shown: the divider is the whole feedback.
    const summary = await api.summarizeThread(threadId, model, effort, permission, () => {});
    completed = summary.completed;
    const saved = await api.getThreadMessages(threadId);
    set((s) => ({
      sending: { ...s.sending, [threadId]: false },
      finished: { ...s.finished, [threadId]: true },
      threads: upsertThread(s.threads, summary.thread),
      messages: { ...s.messages, [threadId]: mergeSaved(saved, s.messages[threadId] ?? []) },
    }));
  } catch (e) {
    reportError(e);
    const saved = await api.getThreadMessages(threadId).catch(() => null);
    set((s) => {
      const shown = s.messages[threadId] ?? [];
      return {
        sending: { ...s.sending, [threadId]: false },
        messages: { ...s.messages, [threadId]: saved ? mergeSaved(saved, shown) : shown.filter((m) => m.id !== pending.id) },
      };
    });
  } finally {
    turnOver();
    afterTurn(threadId, completed);
  }
}

// Turns Rust starts by itself (an automation's run), followed as `deliver` follows the user's.

/** The turns being followed, by thread: what ends each one's tracking. */
const followed = new Map<string, () => void>();
/** Threads whose followed turn ended, for a recovery still reading when it did. */
const ended = new Set<string>();

function follow(thread: ThreadSummary, startedAt?: number) {
  const id = thread.id;
  stopped.delete(id);
  useWorkspace.setState((s) => ({
    threads: upsertThread(s.threads, thread),
    sending: { ...s.sending, [id]: true },
    finished: { ...s.finished, [id]: false },
  }));
  beginTurn(id, startedAt);
  followed.set(id, track(id));
}

/** Reads the messages of a followed turn's thread, again if the turn ended meanwhile. */
async function readFollowed(threadId: string) {
  let turn;
  do {
    turn = followed.get(threadId);
    const saved = await api.getThreadMessages(threadId).catch(() => null);
    if (!saved) return;
    useWorkspace.setState((s) => ({ messages: { ...s.messages, [threadId]: mergeSaved(saved, s.messages[threadId] ?? []) } }));
  } while (followed.get(threadId) !== turn);
}

/** Adds those Rust made on its own, which the list doesn't have. */
export function addWorktrees(made: Worktree[]) {
  useWorkspace.setState((s) => ({
    worktrees: [...s.worktrees, ...made.filter((w) => !s.worktrees.some((known) => known.id === w.id))],
  }));
}

/** A turn began: `saved` is what it put in the thread. A message sent meanwhile queues, as beside any turn. */
export function followTurn(thread: ThreadSummary, saved: Message[], worktree: Worktree | null = null) {
  const id = thread.id;
  if (worktree) addWorktrees([worktree]);
  if (!followed.has(id)) follow(thread);
  // The next step of a workflow, which may run with another model.
  else useWorkspace.setState((s) => ({ threads: upsertThread(s.threads, thread) }));
  const shown = useWorkspace.getState().messages[id];
  if (!shown) return void readFollowed(id);
  const known = new Set(shown.map((m) => m.id));
  useWorkspace.setState((s) => ({ messages: { ...s.messages, [id]: [...shown, ...saved.filter((m) => !known.has(m.id))] } }));
}

function whenLoaded(): Promise<void> {
  if (useWorkspace.getState().loaded) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useWorkspace.subscribe((s) => {
      if (!s.loaded) return;
      stop();
      resolve();
    });
  });
}

/** Follows a turn that was already going when the app started listening, as after a reload. */
export async function followRunning(threadId: string, startedAt: number) {
  await whenLoaded();
  const find = () => useWorkspace.getState().threads.find((t) => t.id === threadId);
  if (!find()) {
    // Made by the run: added without touching the selection.
    const workspace = await api.getWorkspace().catch(() => null);
    if (!workspace) return;
    addWorktrees(workspace.worktrees);
    useWorkspace.setState((s) => ({
      threads: [...s.threads, ...workspace.threads.filter((t) => !s.threads.some((known) => known.id === t.id))],
    }));
  }
  const thread = find();
  if (!thread || ended.has(threadId) || inflight.has(threadId)) return;
  follow(thread, startedAt);
  await readFollowed(threadId);
}

/**
 * The end of a followed turn. `thread` is null and `saved` empty when it could not be saved. One
 * that `continues` has another right after it in the thread, so the thread is not let go of:
 * what is queued waits, and Stop still reaches it.
 */
export function endFollowedTurn(
  threadId: string,
  thread: ThreadSummary | null,
  saved: Message[],
  completed: boolean,
  continues = false,
) {
  const done = followed.get(threadId);
  if (!continues) {
    followed.delete(threadId);
    ended.add(threadId);
  }
  const ids = new Set(saved.map((m) => m.id));
  useWorkspace.setState((s) => {
    const shown = s.messages[threadId];
    return {
      sending: done && !continues ? { ...s.sending, [threadId]: false } : s.sending,
      finished: done && !continues ? { ...s.finished, [threadId]: true } : s.finished,
      // Not added when it is not there: it was deleted meanwhile.
      threads: thread ? s.threads.map((t) => (t.id === thread.id ? thread : t)) : s.threads,
      messages:
        shown && saved.length > 0
          ? { ...s.messages, [threadId]: replaceInPlace(shown, (m) => ids.has(m.id), saved) ?? [...shown, ...saved] }
          : s.messages,
    };
  });
  if (!done) return;
  if (continues) {
    beginTurn(threadId);
    // A new one, so a read still on its way is done again and has what this turn saved.
    followed.set(threadId, () => done());
    return;
  }
  endTurn(threadId);
  done();
  afterTurn(threadId, completed);
}

/** Lets go of a followed turn whose run is over without its end having been told. */
export function releaseFollowed(threadId: string) {
  if (followed.has(threadId)) endFollowedTurn(threadId, null, [], false);
}

/** Runs a message next to the thread's turn. False when it was not saved. */
async function deliverRun(id: string, message: QueuedMessage): Promise<boolean> {
  const set = useWorkspace.setState;
  let reached = false;
  const markSaved = once(() => {
    reached = true;
    message.onSaved();
  });
  const run = newRunId();
  const request = sendRequest(id, message);
  const isCopy = (m: Message) => m.run === run;
  /** The run is over, and `reply` is what the thread shows of it; null leaves what it has. */
  const settle = (s: WorkspaceState, reply: Message[] | null) => {
    const shown = s.messages[id];
    const left = (s.runs[id] ?? []).filter((r) => r !== run);
    return {
      runs: left.length > 0 ? { ...s.runs, [id]: left } : omit(s.runs, [id]),
      messages: shown && reply ? { ...s.messages, [id]: replaceInPlace(shown, isCopy, reply) ?? shown } : s.messages,
    };
  };
  set((s) => ({
    runs: { ...s.runs, [id]: [...(s.runs[id] ?? []), run] },
    finished: { ...s.finished, [id]: false },
    messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), { ...shownMessage(message, run), createdAt: Date.now() }] },
  }));
  beginTurn(run);
  const runOver = track(run);
  try {
    const result = await api.runParallel(request, run, (event) => {
      markSaved();
      pushTurnEvent(run, event);
    });
    markSaved();
    useUi.getState().touchModel(request.model);
    set((s) => ({
      ...settle(s, result.messages),
      finished: { ...s.finished, [id]: true },
      threads: upsertThread(s.threads, result.thread),
    }));
    return true;
  } catch (e) {
    reportError(e);
    const saved = await api.getThreadMessages(id).catch(() => null);
    const own = saved?.filter(isCopy) ?? [];
    const kept = reached || own.length > 0;
    set((s) => settle(s, own.length > 0 || !kept ? own : null));
    if (kept) markSaved();
    return kept;
  } finally {
    endTurn(run);
    runOver();
    refreshIfWorking(id);
  }
}

/** Letters and digits only: Rust takes no other. */
function newRunId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

let messageSeq = 0;

const LAST_SELECTION_KEY = "tiny-coder:selection";

function rememberSelection(projectId: string | null, worktreeId: string | null, threadId: string | null) {
  localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify({ projectId, worktreeId, threadId }));
}

function upsertThread(threads: ThreadSummary[], thread: ThreadSummary) {
  const exists = threads.some((t) => t.id === thread.id);
  return exists ? threads.map((t) => (t.id === thread.id ? thread : t)) : [...threads, thread];
}

/** Adds or replaces a thread Rust made or changed, leaving the selection as it is. */
export function putThread(thread: ThreadSummary) {
  useWorkspace.setState((s) => ({ threads: upsertThread(s.threads, thread) }));
}

/** Threads whose messages stay loaded, last opened first. Rust has them all, and opening one is quick. */
let recentThreads: string[] = [];
const KEEP_THREADS = 6;

/** The loaded messages without those of threads opened long ago. One with an agent at work, or messages queued, keeps its own. */
function trimMessages(s: WorkspaceState, opened: string) {
  recentThreads = [opened, ...recentThreads.filter((id) => id !== opened)].slice(0, KEEP_THREADS);
  return Object.fromEntries(
    Object.entries(s.messages).filter(([id]) => recentThreads.includes(id) || isWorking(s, id) || s.queued[id]),
  );
}

/** State without the given threads, their messages and what they had queued; clears the selection if it was one of them. */
function withoutThreads(s: WorkspaceState, gone: Set<string>) {
  return {
    threads: s.threads.filter((t) => !gone.has(t.id)),
    messages: omit(s.messages, [...gone]),
    queued: omit(s.queued, [...gone]),
    activeThreadId: s.activeThreadId && gone.has(s.activeThreadId) ? null : s.activeThreadId,
  };
}

/** A folder or a thread was opened: the view showing it comes back. */
const showThread = () => useUi.getState().showThread();

/** Makes a thread the open one and reads its messages, leaving the view as it is. */
async function openThread(threadId: string) {
  const { setState: set, getState: get } = useWorkspace;
  const thread = get().threads.find((t) => t.id === threadId);
  if (!thread) return;
  set((s) => ({
    activeThreadId: threadId,
    activeProjectId: thread.projectId,
    activeWorktreeId: thread.worktreeId,
    finished: { ...s.finished, [threadId]: false },
    messages: trimMessages(s, threadId),
  }));
  rememberSelection(thread.projectId, thread.worktreeId, threadId);
  await loadThread(threadId);
}

/**
 * Reads a thread's messages unless they are loaded. A chat that shows a thread without opening it
 * (a bot's) calls it; only opening one lets go of those of others, so two chats at once keep theirs.
 */
export async function loadThread(threadId: string): Promise<string | null> {
  const { setState: set, getState: get } = useWorkspace;
  if (get().messages[threadId]) return null;
  try {
    const saved = await api.getThreadMessages(threadId);
    set((s) => {
      // A message sent while this loaded is there already: what was saved before it goes above.
      const sent = s.messages[threadId] ?? [];
      const before = saved.filter((m) => !sent[0] || m.createdAt < sent[0].createdAt);
      return { messages: { ...s.messages, [threadId]: [...before, ...sent] } };
    });
    return null;
  } catch (e) {
    reportError(e);
    return toAppError(e).message;
  }
}

/** Re-reads git for a project's folder and its worktrees, which share their branches. Only the open one shows its changes. */
function refreshProjectGit(projectId: string) {
  const { worktrees, activeProjectId, activeWorktreeId } = useWorkspace.getState();
  const ids = [projectId, ...worktrees.filter((w) => w.projectId === projectId).map((w) => w.id)];
  const { refresh, refreshOverview } = useGit.getState();
  for (const id of ids) void (id === (activeWorktreeId ?? activeProjectId) ? refresh(id) : refreshOverview(id));
}

/** Tells the user right after adding a folder that git features need a repository. */
async function warnIfNotRepo(rootId: string) {
  await useGit.getState().refresh(rootId);
  if (useGit.getState().byProject[rootId]?.error?.kind === "notGitRepo") {
    useToasts.getState().show("Not a git repository. Branches, worktrees and changes need one.");
  }
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  loaded: false,
  projects: [],
  worktrees: [],
  threads: [],
  activeProjectId: null,
  activeWorktreeId: null,
  activeThreadId: null,
  expanded: {},
  messages: {},
  sending: {},
  runs: {},
  queued: {},
  settling: {},
  finished: {},

  load: async () => {
    try {
      const workspace = await api.getWorkspace();
      let projectId: string | null = null;
      let worktreeId: string | null = null;
      let threadId: string | null = null;
      try {
        const saved = JSON.parse(localStorage.getItem(LAST_SELECTION_KEY) ?? "{}");
        if (workspace.projects.some((p) => p.id === saved.projectId)) projectId = saved.projectId;
        if (workspace.worktrees.some((w) => w.id === saved.worktreeId && w.projectId === projectId)) {
          worktreeId = saved.worktreeId;
        }
        if (workspace.threads.some((t) => t.id === saved.threadId)) threadId = saved.threadId;
      } catch {
        // ignore a corrupt saved selection
      }
      projectId ??= workspace.projects[0]?.id ?? null;
      set({
        loaded: true,
        projects: workspace.projects,
        worktrees: workspace.worktrees,
        threads: workspace.threads,
        activeProjectId: projectId,
        activeWorktreeId: worktreeId,
        expanded: projectId ? { [projectId]: true } : {},
      });
      const restored = workspace.threads.find((t) => t.id === threadId);
      // Which chats are the bots' is theirs to say.
      if (restored?.botId) await useBots.getState().load();
      if (restored && isBotChat(restored, useBots.getState().list)) await useBots.getState().show(restored);
      // Not `selectThread`: the view the user is on by now stays.
      else if (threadId) await openThread(threadId);
    } catch (e) {
      set({ loaded: true });
      reportError(e);
    }
  },

  openProject: async ({ show = true } = {}) => {
    try {
      const project = await api.openProject();
      if (!project) return null;
      const isNew = !get().projects.some((p) => p.id === project.id);
      set((s) => ({
        projects: isNew ? [...s.projects, project] : s.projects,
        activeProjectId: project.id,
        activeWorktreeId: null,
        activeThreadId: null,
        expanded: { ...s.expanded, [project.id]: true },
      }));
      rememberSelection(project.id, null, null);
      if (show) showThread();
      if (isNew) void warnIfNotRepo(project.id);
      return project;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  removeProject: async (projectId) => {
    try {
      const rootIds = [projectId, ...get().worktrees.filter((w) => w.projectId === projectId).map((w) => w.id)];
      const threadIds = get().threads.filter((t) => t.projectId === projectId).map((t) => t.id);
      await settled(threadIds, () => api.removeProject(projectId));
      set((s) => {
        const projects = s.projects.filter((p) => p.id !== projectId);
        const removedActive = s.activeProjectId === projectId;
        const gone = new Set(s.threads.filter((t) => t.projectId === projectId).map((t) => t.id));
        return {
          ...withoutThreads(s, gone),
          expanded: omit(s.expanded, rootIds),
          projects,
          worktrees: s.worktrees.filter((w) => w.projectId !== projectId),
          activeProjectId: removedActive ? (projects[0]?.id ?? null) : s.activeProjectId,
          activeWorktreeId: removedActive ? null : s.activeWorktreeId,
          activeThreadId: removedActive ? null : s.activeThreadId,
        };
      });
      // Same tick as the above, so the Terminal tab never opens a new shell for a folder on its way out.
      useUi.getState().forgetFolders(rootIds);
      useGit.getState().forget(rootIds);
      usePulls.getState().forget(rootIds);
      useSkills.getState().forget(rootIds);
      useOrder.getState().forget(projectId, rootIds);
      useBots.getState().forgetProject(projectId);
      forgetDrafts(rootIds);
    } catch (e) {
      reportError(e);
    }
  },

  selectProject: (projectId) => {
    showThread();
    set((s) => {
      const thread = s.threads.find((t) => t.id === s.activeThreadId);
      const keep = thread?.projectId === projectId && thread.worktreeId === null;
      return {
        activeProjectId: projectId,
        activeWorktreeId: null,
        activeThreadId: keep ? s.activeThreadId : null,
      };
    });
    rememberSelection(projectId, null, get().activeThreadId);
  },

  toggleProject: (projectId) => {
    set((s) => ({ expanded: { ...s.expanded, [projectId]: !s.expanded[projectId] } }));
  },

  toggleGroup: (key) => {
    set((s) => ({ expanded: { ...s.expanded, [key]: !(s.expanded[key] ?? true) } }));
  },

  selectWorktree: (worktreeId) => {
    const worktree = get().worktrees.find((w) => w.id === worktreeId);
    if (!worktree) return;
    showThread();
    set((s) => {
      const thread = s.threads.find((t) => t.id === s.activeThreadId);
      const keep = thread?.worktreeId === worktreeId;
      return {
        activeProjectId: worktree.projectId,
        activeWorktreeId: worktreeId,
        activeThreadId: keep ? s.activeThreadId : null,
      };
    });
    rememberSelection(worktree.projectId, worktreeId, get().activeThreadId);
  },

  createWorktree: async (projectId, name) => {
    try {
      const worktree = await api.createWorktree(projectId, name);
      set((s) => ({
        worktrees: [...s.worktrees, worktree],
        activeProjectId: projectId,
        activeWorktreeId: worktree.id,
        activeThreadId: null,
        expanded: { ...s.expanded, [projectId]: true, [worktree.id]: true },
      }));
      rememberSelection(projectId, worktree.id, null);
      showThread();
      void useGit.getState().refresh(worktree.id);
      return worktree;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  removeWorktree: async (worktreeId, force) => {
    const threadIds = get().threads.filter((t) => t.worktreeId === worktreeId).map((t) => t.id);
    try {
      // An agent still at work would write into the folder while it goes away.
      await settled(threadIds, () => api.removeWorktree(worktreeId, force));
    } catch (e) {
      if (toAppError(e).kind === "needsForce") return "needsForce";
      reportError(e);
      return "failed";
    }
    const ui = useUi.getState();
    for (const tab of ui.terminals.filter((t) => t.projectId === worktreeId)) ui.closeTerminal(tab.key);
    set((s) => {
      const gone = new Set(s.threads.filter((t) => t.worktreeId === worktreeId).map((t) => t.id));
      return {
        ...withoutThreads(s, gone),
        worktrees: s.worktrees.filter((w) => w.id !== worktreeId),
        activeWorktreeId: s.activeWorktreeId === worktreeId ? null : s.activeWorktreeId,
      };
    });
    useUi.getState().forgetLayouts([worktreeId, ...threadIds]);
    const { activeProjectId, activeWorktreeId, activeThreadId } = get();
    rememberSelection(activeProjectId, activeWorktreeId, activeThreadId);
    return "removed";
  },

  renameBranch: async (projectId, from, to) => {
    try {
      const name = await api.renameBranch(projectId, from, to);
      useToasts.getState().show("Renamed branch", placeLabel(projectId, `${from} → ${name}`));
      refreshProjectGit(projectId);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    }
  },

  createThread: async (target, { takeover, keepLayout = false } = {}) => {
    const state = get();
    const projectId = target?.projectId ?? state.activeProjectId;
    if (!projectId) return null;
    const worktreeId = target ? (target.worktreeId ?? null) : state.activeWorktreeId;
    const rootId = worktreeId ?? projectId;
    try {
      const thread = await api.createThread(projectId, worktreeId, takeover);
      if (keepLayout && rootOf(get()) === rootId) useUi.getState().keepLayout({ key: thread.id, rootId });
      set((s) => ({
        threads: [...s.threads, thread],
        messages: { ...s.messages, [thread.id]: [] },
        activeProjectId: projectId,
        activeWorktreeId: worktreeId,
        activeThreadId: thread.id,
        expanded: { ...s.expanded, [projectId]: true, [rootId]: true },
      }));
      rememberSelection(projectId, worktreeId, thread.id);
      showThread();
      return thread;
    } catch (e) {
      reportError(e);
      return null;
    }
  },

  selectThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread) return;
    if (thread.botId && useBots.getState().list === null) await useBots.getState().load();
    // A bot's chat is never the open thread: it shows in the Bots view.
    if (isBotChat(thread, useBots.getState().list)) return useBots.getState().show(thread);
    // Also for the open one, which another view may be covering.
    showThread();
    await openThread(threadId);
  },

  renameThread: async (threadId, title) => {
    try {
      const thread = await api.renameThread(threadId, title);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  deleteThread: async (threadId) => {
    try {
      await settled([threadId], async () => {
        await api.deleteThread(threadId);
        set((s) => withoutThreads(s, new Set([threadId])));
        // After the set, which saves the panel of the thread that was open.
        useUi.getState().forgetLayouts([threadId]);
      });
    } catch (e) {
      reportError(e);
    }
  },

  deleteAutomation: async (automationId) => {
    const made = (s: WorkspaceState) => s.threads.filter((t) => t.automationId === automationId).map((t) => t.id);
    await settled(made(get()), async () => {
      const gone = await api.deleteAutomation(automationId);
      // Also one a run added while the others were stopping.
      const threadIds = [...made(get()), ...gone];
      set((s) => withoutThreads(s, new Set(threadIds)));
      useUi.getState().forgetLayouts(threadIds);
    });
  },

  setThreadModel: async (threadId, model) => {
    try {
      const thread = await api.setThreadModel(threadId, model);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  setThreadEffort: async (threadId, effort) => {
    try {
      const thread = await api.setThreadEffort(threadId, effort);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  setThreadPermission: async (threadId, permission) => {
    try {
      const thread = await api.setThreadPermission(threadId, permission);
      set((s) => ({ threads: upsertThread(s.threads, thread) }));
    } catch (e) {
      reportError(e);
    }
  },

  stopTurn: async (threadId) => {
    if (inflight.has(threadId)) {
      stopped.add(threadId);
      setQueue(threadId, hold);
    }
    try {
      await api.stopTurn(threadId);
    } catch (e) {
      reportError(e);
    }
  },

  stopRun: async (threadId, run) => {
    await stopAndWait(threadId, run);
  },

  pauseRun: async (threadId, run, paused) => {
    try {
      const is = await api.pauseRun(threadId, run, paused);
      const live = useLive.getState().turns[run];
      // Over or told to stop meanwhile: whatever it answered, there is nothing to say.
      if (!live || live.stopping) return;
      markTurn(run, { paused: is });
      if (paused && !is) useToasts.getState().show("Couldn't pause the run");
    } catch (e) {
      reportError(e);
    }
  },

  cleanThread: async (threadId) => {
    try {
      // The stopped turn saves its messages first; clearing before that would let them land after.
      await settled([threadId], async () => {
        const thread = await api.cleanThread(threadId);
        set((s) => ({
          threads: upsertThread(s.threads, thread),
          messages: { ...s.messages, [threadId]: [] },
          queued: omit(s.queued, [threadId]),
          finished: { ...s.finished, [threadId]: false },
        }));
      });
    } catch (e) {
      reportError(e);
    }
  },

  summarizeThread: async (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    const model = modelFor(thread);
    if (!PROVIDERS[providerOf(model)].commands) {
      useToasts.getState().show("Commands need Claude Code");
      return;
    }
    if (!thread?.turnModel) {
      useToasts.getState().show("Nothing to summarize yet");
      return;
    }
    // Rust refuses it too, but only once the running turn is stopped.
    if (!hasProvider(thread.turnModel) || providerOf(thread.turnModel) !== providerOf(model)) {
      useToasts.getState().show("Only a conversation with Claude Code can be summarized");
      return;
    }
    if (!settlingNow(threadId)) await takeTurn(threadId, () => runSummary(threadId, model));
  },

  sendMessage: async (text, attachments = [], references = [], comments = [], onSaved = () => {}, to) => {
    // The user stays where they were, so a thread made for the message keeps the side panel.
    const threadId = to ?? get().activeThreadId ?? (await get().createThread(undefined, { keepLayout: true }))?.id;
    if (!threadId) return false;
    const createdAt = Date.now();
    const message: QueuedMessage = {
      id: `pending-${createdAt}-${++messageSeq}`,
      text: text.trim(),
      attachments,
      references,
      comments,
      createdAt,
      sending: false,
      held: false,
      onSaved,
    };
    if (settlingNow(threadId)) {
      useToasts.getState().show("Wait for the agent to stop");
      return false;
    }
    if (!inflight.has(threadId)) return deliver(threadId, message);
    setQueue(threadId, (queue) => [...queue, message]);
    return true;
  },

  sendNow: async (threadId, messageId) => {
    const marked = settlingNow(threadId) ? null : markSending(get().queued[threadId] ?? [], messageId);
    if (!marked) return;
    // It stays in sight, on its way, until the turn it stops is saved.
    setQueue(threadId, () => marked);
    await takeTurn(threadId, async () => {
      // No longer on its way: the thread was being cleaned or removed meanwhile, and that failed.
      const message = get().queued[threadId]?.find((m) => m.id === messageId && m.sending);
      if (message) await sendQueued(threadId, message);
    });
  },

  runInParallel: async (threadId, messageId) => {
    const message = stillQueued(get().queued[threadId] ?? [], messageId);
    // Without a turn to run next to, it is an ordinary message.
    if (!message || !inflight.has(threadId) || settlingNow(threadId)) return;
    setQueue(threadId, (queue) => queue.filter((m) => m.id !== messageId));
    if (!(await deliverRun(threadId, message))) requeue(threadId, message);
  },

  removeQueued: (threadId, messageId) => {
    if (stillQueued(get().queued[threadId] ?? [], messageId)) {
      setQueue(threadId, (queue) => queue.filter((m) => m.id !== messageId));
    }
  },

  updateQueued: (threadId, messageId) => {
    const message = settlingNow(threadId) ? null : stillQueued(get().queued[threadId] ?? [], messageId);
    if (!message) return;
    const drafts = useComposerDrafts.getState();
    const references = useReferences.getState();
    const merged = mergeDraft(message, {
      text: drafts.text[threadId] ?? "",
      attachments: drafts.attachments[threadId] ?? [],
      references: references.byThread[threadId] ?? [],
      comments: references.comments[threadId] ?? [],
    });
    if ("over" in merged) {
      const max = merged.over === "files" ? MAX_ATTACHMENTS : MAX_REFERENCES;
      useToasts.getState().show(`Up to ${max} ${merged.over} per message. Remove some from the composer first`);
      return;
    }
    setQueue(threadId, (queue) => queue.filter((m) => m.id !== messageId));
    drafts.set(threadId, merged.draft.text);
    drafts.setAttachments(threadId, () => merged.draft.attachments);
    references.set(threadId, merged.draft.references);
    references.setComments(threadId, merged.draft.comments);
    references.focusComposer(threadId);
  },

  queuedToNewThread: async (threadId, messageId) => {
    const source = get().threads.find((t) => t.id === threadId);
    const marked = settlingNow(threadId) ? null : markSending(get().queued[threadId] ?? [], messageId);
    if (!source || !marked) return;
    // It stays here, on its way, until there is a thread to take it.
    setQueue(threadId, () => marked);
    const { model, effort, permission } = turnSettings(threadId);
    const target = { projectId: source.projectId, worktreeId: source.worktreeId };
    // Set by Rust: only the source thread's own says its model may run when it has left the list.
    const created = await get().createThread(target, { takeover: { fromThreadId: threadId, model, effort, permission } });
    // No longer on its way: this thread was being cleaned or removed meanwhile.
    const message = get().queued[threadId]?.find((m) => m.id === messageId && m.sending);
    if (!message) return;
    if (!created) return setQueue(threadId, (queue) => putBack(queue, message));
    setQueue(threadId, (queue) => queue.filter((m) => m.id !== messageId));
    await sendQueued(created.id, message);
  },
}));

const rootOf = (s: WorkspaceState) => s.activeWorktreeId ?? s.activeProjectId;

/** The id of the folder on screen, outside React. */
export const activeRootId = () => rootOf(useWorkspace.getState());

// Diffs are large: only the folder on screen keeps them.
useWorkspace.subscribe((state, prev) => {
  const left = rootOf(prev);
  if (left && left !== rootOf(state)) useGit.getState().release(left);
});

/** Whose side panel is on screen. Thread and folder ids are uuids, so one key space serves both. */
function layoutPlace(s: WorkspaceState) {
  const rootId = rootOf(s);
  return rootId ? { key: s.activeThreadId ?? rootId, rootId } : null;
}

// Each thread keeps its own side panel.
useWorkspace.subscribe((state, prev) => {
  const from = layoutPlace(prev);
  const to = layoutPlace(state);
  if (from?.key !== to?.key) useUi.getState().switchLayout(from, to);
});

/**
 * Set around a chat that shows a thread other than the open one (a bot's): the hooks below then
 * answer that thread and its folder, which the orchestrator's has none of.
 */
export const ChatScope = createContext<string | null>(null);

const scoped = (s: WorkspaceState, scope: string) => s.threads.find((t) => t.id === scope);

export function useActiveProject() {
  const scope = useContext(ChatScope);
  return useWorkspace((s) => {
    const id = scope === null ? s.activeProjectId : scoped(s, scope)?.projectId;
    return s.projects.find((p) => p.id === id) ?? null;
  });
}

export function useActiveWorktree() {
  const scope = useContext(ChatScope);
  return useWorkspace((s) => {
    const id = scope === null ? s.activeWorktreeId : scoped(s, scope)?.worktreeId;
    return s.worktrees.find((w) => w.id === id) ?? null;
  });
}

/** The folder git, files and terminals act on: the active worktree, else the active project. */
/** "repo · what", so a toast says where something happened. A worktree's repo is its project. */
export function placeLabel(rootId: string, what: string | null): string {
  const { projects, worktrees } = useWorkspace.getState();
  const projectId = worktrees.find((w) => w.id === rootId)?.projectId ?? rootId;
  const repo = projects.find((p) => p.id === projectId)?.name;
  return [repo, what].filter(Boolean).join(" · ");
}

export function useActiveRoot(): Root | null {
  const project = useActiveProject();
  const worktree = useActiveWorktree();
  return worktree ?? project;
}

export function useActiveThread() {
  const scope = useContext(ChatScope);
  return useWorkspace((s) => s.threads.find((t) => t.id === (scope ?? s.activeThreadId)) ?? null);
}
