import { invoke, type InvokeArgs } from "@tauri-apps/api/core";

export type AppErrorKind =
  | "notFound"
  | "invalidInput"
  | "notGitRepo"
  | "git"
  | "needsForce"
  | "network"
  | "internal";

export interface AppError {
  kind: AppErrorKind;
  message: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

export function toAppError(e: unknown): AppError {
  return isAppError(e) ? e : { kind: "internal", message: String(e) };
}

/** `invoke` that always rejects with an `AppError`. */
export async function call<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toAppError(e);
  }
}
