import { useMemo, useState } from "react";
import {
  asksFullAccess,
  errorField,
  inputOf,
  asSaved,
  nameFrom,
  newForm,
  stepsOf,
  targetsOf,
  withPrompt,
  withTargets,
  type AutomationForm,
  type Folder,
  type FormField,
} from "../../lib/automations";
import { sameJson } from "../../lib/equal";
import { toAppError } from "../../lib/ipc";
import { localZone } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { draftKey, useAutomations } from "../../store/automations";
import { useModelFor } from "../../store/models";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";

/** What keeps a form from being saved, and the part it is about when that can be told. */
export interface FormProblem {
  field: FormField | null;
  message: string;
}

const NONE: Automation[] = [];

/** A new automation's form: the folder on screen, and what a new thread would run with. */
export function useNewForm(): AutomationForm {
  const projectId = useWorkspace((s) => s.activeProjectId);
  const worktreeId = useWorkspace((s) => s.activeWorktreeId);
  const model = useModelFor(null);
  const effort = useUi((s) => s.lastEffort);
  const permission = useUi((s) => s.lastPermission);
  return useMemo(
    () => newForm({ timezone: localZone(), projectId, worktreeId, model, effort, permission }),
    [projectId, worktreeId, model, effort, permission],
  );
}

/**
 * The form of a new automation (`id` null) or of a saved one. `base` is what it says until something
 * is changed; from then on it is a draft, kept until it is saved or dropped. A new one's draft is under
 * `key`, so a template's dialog leaves the composer's alone.
 */
export function useAutomationForm(id: string | null, base: AutomationForm, key = draftKey(id)) {
  const draft = useAutomations((s) => s.drafts[key]);
  const setDraft = useAutomations((s) => s.setDraft);
  const save = useAutomations((s) => s.save);
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A linked one runs in its workflow's place: whether its own is still there doesn't matter.
  const inherits = useAutomations((s) => s.list?.find((a) => a.id === id)?.own !== undefined);

  const hasProject = (id: string) => projects.some((p) => p.id === id);
  const isThere = ({ projectId, worktreeId }: Folder) =>
    hasProject(projectId) && (worktreeId === null || worktrees.some((w) => w.id === worktreeId && w.projectId === projectId));

  const typed = draft ?? base;
  const picked = targetsOf(typed);
  const there = picked.filter(isThere);
  // A folder removed since it was picked is left out while another stays, as Rust does with the saved ones.
  const whole = there.length > 0 && there.length < picked.length && !inherits ? { ...typed, ...withTargets(there) } : typed;
  // A draft typed before its status changed must not show the old one.
  // One of those picked may have been deleted since.
  const list = useAutomations((s) => s.list) ?? NONE;
  const steps = id === null ? stepsOf(typed, list) : NONE;
  const form = id === null ? { ...whole, links: steps.map((a) => a.id) } : asSaved(whole, base);
  const { projectId } = form;
  const gone = inherits ? undefined : targetsOf(form).find((t) => !isThere(t));
  const hasFolder = projectId !== null && !gone;

  const problem = ((): FormProblem | null => {
    if (refusal !== null) return { field: errorField(refusal), message: refusal };
    if (!gone) return null;
    return { field: "folder", message: `That ${hasProject(gone.projectId) ? "worktree" : "project"} was removed. Pick another folder.` };
  })();

  /** Onto what the form says by now, not when it was drawn: a template changes it twice in a row. */
  const update = (change: Partial<AutomationForm>) => {
    setRefusal(null);
    const now = useAutomations.getState().drafts[key] ?? base;
    // A saved one's name is the user's.
    const prompt = change.prompt !== undefined && id === null ? withPrompt(now, change.prompt) : null;
    const next = { ...now, ...change, ...prompt };
    if (id === null) return setDraft(key, next);
    // Its first run may have made a thread since; Rust keeps that one too.
    const kept = asSaved(next, base);
    setDraft(key, sameJson(kept, base) ? null : kept);
  };

  /** Null when it was not saved, which `problem` then explains. */
  const submit = async (): Promise<Automation | null> => {
    if (saving || !hasFolder || projectId === null || !form.prompt.trim()) return null;
    setSaving(true);
    setRefusal(null);
    try {
      return await save(id, inputOf({ ...form, projectId, name: form.name.trim() || nameFrom(form.prompt) }), key);
    } catch (e) {
      setRefusal(toAppError(e).message);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setRefusal(null);
    setDraft(key, null);
  };

  /** Whether creating it puts what is linked to it on a schedule with Full access, to be asked first. */
  const linksFullAccess = asksFullAccess([], steps);

  return { form, update, submit, reset, problem, saving, changed: draft !== undefined, hasFolder, linksFullAccess };
}
