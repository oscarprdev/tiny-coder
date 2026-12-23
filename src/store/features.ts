import { create } from "zustand";
import { persist } from "zustand/middleware";
import { type FeatureId, type FeatureOverrides, readOverrides, setFeature } from "../lib/features";

interface FeaturesState {
  /** Only what differs from the defaults, so a changed default still reaches users who never set it. */
  overrides: FeatureOverrides;
  set: (id: FeatureId, on: boolean) => void;
}

export const useFeatures = create<FeaturesState>()(
  persist(
    (set) => ({
      overrides: {},
      set: (id, on) => set((s) => ({ overrides: setFeature(s.overrides, id, on) })),
    }),
    {
      name: "tiny-coder:features",
      version: 1,
      merge: (stored, current) => ({ ...current, overrides: readOverrides((stored as Partial<FeaturesState> | undefined)?.overrides) }),
    },
  ),
);
