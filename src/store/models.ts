import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isBotChat } from "../lib/bots";
import { DEFAULT_MODEL, type ModelOverrides, startingModel, toolModel } from "../lib/models";
import { hasProvider, perProvider, providerOf, PROVIDERS } from "../lib/providers";
import type { ModelInfo, Provider, ThreadSummary } from "../lib/types";
import { type Connection, useAi } from "./ai";
import { useBots } from "./bots";
import { useUi } from "./ui";

interface ModelsState {
  /** Only what differs from the defaults, so newly synced models show up on their own. */
  overrides: ModelOverrides;
  setEnabled: (model: ModelInfo, enabled: boolean) => void;
}

export const useModels = create<ModelsState>()(
  persist(
    (set) => ({
      overrides: {},
      setEnabled: (model, enabled) =>
        set((s) => {
          const { [model.id]: _previous, ...rest } = s.overrides;
          return { overrides: enabled === !model.overflow ? rest : { ...rest, [model.id]: enabled } };
        }),
    }),
    { name: "tiny-coder:models", version: 1 },
  ),
);

type WithModel = ThreadSummary | null | undefined;

/** A provider counts as connected until its check says otherwise, so startup keeps the last model. */
export const connected = (providers: Record<Provider, Connection>) =>
  perProvider((id) => (providers[id].status?.state ?? "connected") === "connected");

/** The model the thread keeps, if its provider is still in the app. */
const ownModel = (thread: WithModel) => (thread?.model && hasProvider(thread.model) ? thread.model : null);

/** What shows in a bot's chat with nothing that can run it, where sending is off: one with the tools. */
const stuck = (own: string | null) => (own && PROVIDERS[providerOf(own)].mcp ? own : DEFAULT_MODEL);

/** The model a thread runs next. A thread keeps its own, even one switched off since. */
export function modelFor(thread: WithModel): string {
  const own = ownModel(thread);
  const { models, providers } = useAi.getState();
  const last = useUi.getState().lastModel;
  const { overrides } = useModels.getState();
  if (thread && isBotChat(thread, useBots.getState().list)) {
    return toolModel(own, last, models, overrides, connected(providers)) ?? stuck(own);
  }
  return own ?? startingModel(last, models, overrides, connected(providers));
}

/** `modelFor`, for components: follows the thread, the list and the switches. */
export function useModelFor(thread: WithModel): string {
  const last = useUi((s) => s.lastModel);
  const overrides = useModels((s) => s.overrides);
  const bot = useBotChat(thread);
  const own = ownModel(thread);
  // Worked out in the selector: a check that changes no model renders nothing.
  return useAi((s) => {
    if (bot) return toolModel(own, last, s.models, overrides, connected(s.providers)) ?? stuck(own);
    return own ?? startingModel(last, s.models, overrides, connected(s.providers));
  });
}

/** Whether the thread is a bot's chat or the orchestrator's. */
export const useBotChat = (thread: WithModel) => useBots((s) => (thread ? isBotChat(thread, s.list) : false));

/** Whether it is one that no connected provider can run. */
export function useNoBotModel(thread: WithModel): boolean {
  const bot = useBotChat(thread);
  return useAi((s) => bot && toolModel(null, "", s.models, {}, connected(s.providers)) === null);
}
