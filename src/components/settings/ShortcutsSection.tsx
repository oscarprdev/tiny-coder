import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { COMMANDS, type CommandId, comboFromEvent, effectiveCombo, formatCombo } from "../../lib/shortcuts";
import { useEscape } from "../../lib/useEscape";
import { useShortcuts } from "../../store/shortcuts";
import { IconButton } from "../ui/IconButton";
import { SettingList, SettingRow, SettingsPage } from "./parts";

export function ShortcutsSection() {
  const overrides = useShortcuts((s) => s.overrides);
  const resetAll = useShortcuts((s) => s.resetAll);
  const [capturing, setCapturing] = useState<CommandId | null>(null);
  const [error, setError] = useState<{ id: CommandId; message: string } | null>(null);
  const customized = Object.keys(overrides).length > 0;

  return (
    <SettingsPage title="Shortcuts" lead="Click a shortcut, then press the keys you want.">
      <SettingList>
        {COMMANDS.map((c) => (
          <ShortcutRow
            key={c.id}
            id={c.id}
            label={c.label}
            capturing={capturing === c.id}
            error={error?.id === c.id ? error.message : null}
            onCapture={() => {
              setError(null);
              setCapturing(c.id);
            }}
            onDone={(message) => {
              setCapturing(null);
              setError(message ? { id: c.id, message } : null);
            }}
          />
        ))}
      </SettingList>

      {/* Keeps its room, so nothing moves when the button comes or goes. */}
      <div className="settings-actions">
        <button
          type="button"
          className="btn btn-sm shortcut-reset"
          disabled={!customized}
          onClick={(e) => {
            // The button goes away: the focus moves to the last row's shortcut.
            const keys = e.currentTarget.closest(".settings-section")?.querySelectorAll<HTMLElement>(".shortcut-key");
            keys?.[keys.length - 1]?.focus();
            resetAll();
          }}
        >
          Reset all
        </button>
      </div>
    </SettingsPage>
  );
}

interface RowProps {
  id: CommandId;
  label: string;
  capturing: boolean;
  error: string | null;
  onCapture: () => void;
  /** Called when capture ends, with the reason a combo was refused. */
  onDone: (error: string | null) => void;
}

function ShortcutRow({ id, label, capturing, error, onCapture, onDone }: RowProps) {
  const overrides = useShortcuts((s) => s.overrides);
  const save = useShortcuts((s) => s.set);
  const reset = useShortcuts((s) => s.reset);
  const combo = formatCombo(effectiveCombo(id, overrides));
  const changed = id in overrides;
  const key = useRef<HTMLButtonElement>(null);

  // Esc ends the capture instead of closing the settings.
  useEscape(() => onDone(null), capturing);
  // While capturing, this listener runs before the global shortcuts and swallows the keys.
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const next = comboFromEvent(e);
      if (next) onDone(save(id, next));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, id, save, onDone]);

  return (
    <SettingRow
      label={label}
      hint={
        error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )
      }
    >
      {(hintId) => (
        <>
          <button
            ref={key}
            type="button"
            className={`shortcut-key${capturing ? " is-capturing" : ""}`}
            aria-label={capturing ? `Press keys for ${label}` : `Change ${label}, now ${combo}`}
            aria-describedby={hintId}
            // Losing the focus ends the capture, and in WebKit a press takes it from the button:
            // the click that should end one would find it over and start another.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.focus();
              if (capturing) onDone(null);
              else onCapture();
            }}
            onBlur={() => capturing && onDone(null)}
          >
            {capturing ? "Press keys…" : combo}
          </button>
          <IconButton
            label={`Reset ${label}`}
            className="shortcut-reset"
            disabled={!changed}
            onClick={() => {
              key.current?.focus();
              reset(id);
            }}
          >
            <RotateCcw size={13} />
          </IconButton>
        </>
      )}
    </SettingRow>
  );
}
