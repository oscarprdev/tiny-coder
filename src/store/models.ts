import { create } from "zustand";
import { persist } from "zustand/middleware";
import { type ModelOverrides, startingModel } from "../lib/models";
import { hasProvider, perProvider } from "../lib/providers";
import type { ModelInfo, Provider } from "../lib/types";
import { type Connection, useAi } from "./ai";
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
const connected = (providers: Record<Provider, Connection>) =>
  perProvider((id) => (providers[id].status?.state ?? "connected") === "connected");

/** The model the thread keeps, if its provider is still in the app. */
const ownModel = (thread: WithModel) => (thread?.model && hasProvider(thread.model) ? thread.model : null);

/** The model a thread runs next. A thread keeps its own, even one switched off since. */
export function modelFor(thread: WithModel): string {
  const own = ownModel(thread);
  if (own) return own;
  const { models, providers } = useAi.getState();
  return startingModel(useUi.getState().lastModel, models, useModels.getState().overrides, connected(providers));
}

/** `modelFor`, for components: follows the thread, the list and the switches. */
export function useModelFor(thread: WithModel): string {
  const last = useUi((s) => s.lastModel);
  const overrides = useModels((s) => s.overrides);
  const own = ownModel(thread);
  // Worked out in the selector: a check that changes no model renders nothing.
  return useAi((s) => own ?? startingModel(last, s.models, overrides, connected(s.providers)));
}
