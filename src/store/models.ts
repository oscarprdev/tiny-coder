import { create } from "zustand";
import { persist } from "zustand/middleware";
import { type ModelOverrides, startingModel } from "../lib/models";
import type { ModelInfo, ProviderState } from "../lib/types";
import { useAi } from "./ai";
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

type WithModel = { model: string | null } | null | undefined;

/** A provider counts as connected until its check says otherwise, so startup keeps the last model. */
const isConnected = (status: { state: ProviderState } | null) => status === null || status.state === "connected";

/** The model a thread runs next. A thread keeps its own, even one switched off since. */
export function modelFor(thread: WithModel): string {
  if (thread?.model) return thread.model;
  const { models, status, grokStatus } = useAi.getState();
  return startingModel(useUi.getState().lastModel, models, useModels.getState().overrides, {
    claude: isConnected(status),
    grok: isConnected(grokStatus),
  });
}

/** `modelFor`, for components: follows the thread, the list and the switches. */
export function useModelFor(thread: WithModel): string {
  const last = useUi((s) => s.lastModel);
  const models = useAi((s) => s.models);
  const overrides = useModels((s) => s.overrides);
  const claude = useAi((s) => isConnected(s.status));
  const grok = useAi((s) => isConnected(s.grokStatus));
  return thread?.model ?? startingModel(last, models, overrides, { claude, grok });
}
