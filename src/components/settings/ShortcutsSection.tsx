import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { COMMANDS, type CommandId, comboFromEvent, effectiveCombo, formatCombo } from "../../lib/shortcuts";
import { useEscape } from "../../lib/useEscape";
import { useShortcuts } from "../../store/shortcuts";
import { IconButton } from "../ui/IconButton";

export function ShortcutsSection() {
  const overrides = useShortcuts((s) => s.overrides);
  const resetAll = useShortcuts((s) => s.resetAll);
  const [capturing, setCapturing] = useState<CommandId | null>(null);
  const [error, setError] = useState<{ id: CommandId; message: string } | null>(null);
  const customized = Object.keys(overrides).length > 0;

  return (
    <section className="settings-section">
      <h2>Shortcuts</h2>
      <p className="settings-lead">Click a shortcut, then press the keys you want. Changes only apply to you.</p>

      <div className="shortcut-list">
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
      </div>

      <div className="settings-actions">
        <button type="button" className="btn btn-sm" disabled={!customized} onClick={resetAll}>
          Reset all
        </button>
      </div>
    </section>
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
  const combo = effectiveCombo(id, overrides);
  const changed = id in overrides;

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
    <div className="shortcut-row">
      <span className="shortcut-label">{label}</span>
      {error && <span className="field-error">{error}</span>}
      <button
        type="button"
        className={`shortcut-key${capturing ? " is-capturing" : ""}`}
        onClick={capturing ? () => onDone(null) : onCapture}
        onBlur={() => capturing && onDone(null)}
      >
        {capturing ? "Press keys…" : formatCombo(combo)}
      </button>
      <IconButton label="Reset shortcut" size="sm" disabled={!changed} onClick={() => reset(id)}>
        <RotateCcw size={13} />
      </IconButton>
    </div>
  );
}
