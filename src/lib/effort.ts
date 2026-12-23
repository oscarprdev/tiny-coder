/** Effort levels, lowest first. Each model takes some of them. Validated again in `services::model_catalog`. */
export const EFFORTS = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
  { id: "xhigh", name: "Extra High" },
  { id: "max", name: "Max" },
  { id: "ultra", name: "Ultra" },
] as const;

export const DEFAULT_EFFORT = "high";

export const effortName = (id: string) => EFFORTS.find((e) => e.id === id)?.name ?? id;
