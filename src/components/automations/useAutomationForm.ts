import { useState } from "react";
import { errorField, inputOf, nameFrom, withPrompt, type AutomationForm, type FormField } from "../../lib/automations";
import { sameJson } from "../../lib/equal";
import { toAppError } from "../../lib/ipc";
import type { Automation } from "../../lib/types";
import { draftKey, useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";

/** What keeps a form from being saved, and the part it is about when that can be told. */
export interface FormProblem {
  field: FormField | null;
  message: string;
}

/**
 * The form of a new automation (`id` null) or of a saved one. `base` is what it says until something
 * is changed; from then on it is a draft, kept until it is saved or dropped.
 */
export function useAutomationForm(id: string | null, base: AutomationForm) {
  const key = draftKey(id);
  const draft = useAutomations((s) => s.drafts[key]);
  const setDraft = useAutomations((s) => s.setDraft);
  const save = useAutomations((s) => s.save);
  const projects = useWorkspace((s) => s.projects);
  const worktrees = useWorkspace((s) => s.worktrees);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const form = draft ?? base;
  const { projectId, worktreeId } = form;
  const hasProject = projects.some((p) => p.id === projectId);
  const hasFolder = hasProject && (worktreeId === null || worktrees.some((w) => w.id === worktreeId && w.projectId === projectId));

  const problem = ((): FormProblem | null => {
    if (refusal !== null) return { field: errorField(refusal), message: refusal };
    if (projectId === null || hasFolder) return null;
    return { field: "folder", message: `That ${hasProject ? "worktree" : "project"} was removed. Pick another folder.` };
  })();

  /** Onto what the form says by now, not when it was drawn: a template changes it twice in a row. */
  const update = (change: Partial<AutomationForm>) => {
    setRefusal(null);
    const now = useAutomations.getState().drafts[key] ?? base;
    // A saved one's name is the user's.
    const prompt = change.prompt !== undefined && id === null ? withPrompt(now, change.prompt) : null;
    const next = { ...now, ...change, ...prompt };
    if (id === null) return setDraft(key, next);
    // Its first run may have made the thread since; Rust keeps that one too.
    const sameFolder = next.projectId === base.projectId && next.worktreeId === base.worktreeId;
    if (next.reuseThread && sameFolder) next.threadId ??= base.threadId;
    setDraft(key, sameJson(next, base) ? null : next);
  };

  /** Null when it was not saved, which `problem` then explains. */
  const submit = async (): Promise<Automation | null> => {
    if (saving || !hasFolder || projectId === null || !form.prompt.trim()) return null;
    setSaving(true);
    setRefusal(null);
    try {
      return await save(id, inputOf({ ...form, projectId, name: form.name.trim() || nameFrom(form.prompt) }));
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

  return { form, update, submit, reset, problem, saving, changed: draft !== undefined, hasFolder };
}
