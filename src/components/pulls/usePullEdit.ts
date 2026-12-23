import { useState } from "react";
import { gitEditPullRequest } from "../../lib/commands";
import type { PullEdit } from "../../lib/types";
import { useForge } from "../../store/forge";
import { reportError, useToasts } from "../../store/toasts";
import { placeLabel } from "../../store/workspace";

/** Changes a pull request's title, text or base. `save` is true once the new one is read. */
export function usePullEdit(rootId: string, number: number, reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const forge = useForge(rootId);

  const save = async (edit: PullEdit): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    const where = placeLabel(rootId, forge.ref(number));
    try {
      await gitEditPullRequest(rootId, number, edit);
      useToasts.getState().show(`Updated ${forge.noun}`, where);
      await reload();
      return true;
    } catch (e) {
      reportError(e, `Update failed · ${where}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { busy, save };
}
