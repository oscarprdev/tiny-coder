import { useId, useState, type FormEvent } from "react";
import { toAppError } from "../../lib/ipc";
import type { CustomAction } from "../../lib/types";
import { useCustomActions } from "../../store/customActions";
import { Button } from "../ui/Button";
import { SettingsSheet } from "./parts";

interface CustomActionSheetProps {
  /** The one to change; null for a new one. */
  action: CustomAction | null;
  onClose: () => void;
}

/** An action's title and command, in a dialog over Settings or on its own. */
export function CustomActionSheet({ action, onClose }: CustomActionSheetProps) {
  return (
    <SettingsSheet title={action ? "Edit action" : "New action"} onClose={onClose}>
      {(close) => <ActionForm action={action} close={close} />}
    </SettingsSheet>
  );
}

function ActionForm({ action, close }: { action: CustomAction | null; close: () => void }) {
  const save = useCustomActions((s) => s.save);
  const [title, setTitle] = useState(action?.title ?? "");
  const [command, setCommand] = useState(action?.command ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleId = useId();
  const commandId = useId();

  const unchanged = action !== null && title.trim() === action.title && command.trim() === action.command;
  const blocked = !title.trim() || !command.trim() || unchanged;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (blocked || saving) return;
    setSaving(true);
    setError(null);
    try {
      await save(action?.id ?? null, title, command);
      close();
    } catch (failure) {
      setError(toAppError(failure).message);
      setSaving(false);
    }
  };

  return (
    <form className="settings-form custom-action-form" onSubmit={(e) => void submit(e)}>
      <div className="field">
        <label htmlFor={titleId}>Title</label>
        <input
          id={titleId}
          value={title}
          maxLength={40}
          placeholder="Build"
          autoFocus
          aria-describedby={`${titleId}-hint`}
          onKeyDown={(e) => {
            // The Enter that ends an IME composition must not send the form.
            if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
          }}
          onChange={(e) => {
            setTitle(e.target.value);
            setError(null);
          }}
        />
        <span id={`${titleId}-hint`}>Its name in Quick actions.</span>
      </div>
      <div className="field">
        <label htmlFor={commandId}>Command</label>
        <textarea
          id={commandId}
          value={command}
          rows={6}
          maxLength={4000}
          placeholder="pnpm build"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          aria-describedby={`${commandId}-hint`}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) void submit(e);
          }}
          onChange={(e) => {
            setCommand(e.target.value);
            setError(null);
          }}
        />
        <span id={`${commandId}-hint`}>
          Runs in the open folder with your shell, so aliases from .zshrc work. It can't ask for input.
        </span>
      </div>
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
      <div className="settings-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <Button type="submit" className="btn btn-primary" busy={saving} disabled={blocked}>
          {action ? "Save" : "Create"}
        </Button>
      </div>
    </form>
  );
}
