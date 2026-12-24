import { useId, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { asksFullAccess, hasWords, linkNote, movedBy, stepsOf, targetsOf } from "../../lib/automations";
import { focusBeside } from "../../lib/focusBeside";
import { toAppError } from "../../lib/ipc";
import { shortSchedule } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useReorder, type Reorder } from "../../lib/useReorder";
import { useAutomations } from "../../store/automations";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { SettingsPanel, SettingsSheet } from "../settings/parts";
import { Button } from "../ui/Button";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { SearchField } from "../ui/SearchField";
import { AutomationModel } from "./parts";
import { ProjectChip } from "./ProjectChip";
import { Step, StepLine, StepNumber } from "./StepLine";

/** As Rust allows. */
const MAX_LINKS = 10;
/** With more to choose from, they can be searched. */
const SEARCH_OVER = 6;

/** Which automations run after one, in order. */
export function LinkDialog() {
  const head = useAutomations((s) => s.list?.find((a) => a.id === s.workflow));
  const close = useAutomations((s) => s.closeWorkflow);
  if (!head) return null;
  return (
    <SettingsSheet
      key={head.id}
      title="Link automations"
      lead={`When “${head.name}” finishes, these run next, one after another, in the same thread.`}
      onClose={close}
    >
      {(fade) => <LinkForm head={head} close={fade} />}
    </SettingsSheet>
  );
}

function LinkForm({ head, close }: { head: Automation; close: () => void }) {
  const list = useAutomations((s) => s.list) ?? [];
  const setLinks = useAutomations((s) => s.setLinks);
  const saved = stepsOf(head, list).map((a) => a.id);
  const [picked, setPicked] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const gate = useFullAccessGate();

  // One deleted meanwhile just leaves.
  const steps = picked.flatMap((id) => list.find((a) => a.id === id) ?? []);
  const ids = steps.map((a) => a.id);
  const unchanged = ids.join() === saved.join();

  const edit = (next: string[]) => {
    setPicked(next);
    setError(null);
  };
  const reorder = useReorder(ids, edit);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await setLinks(head.id, ids);
      close();
    } catch (failure) {
      setError(toAppError(failure).message);
      setSaving(false);
    }
  };

  return (
    <>
      <div className="link-form" data-focus-area>
        <StepLine>
          <Step>
            <StepNumber n={1} />
            <div className="link-step">
              <div className="link-step-line">
                <span className="truncate">{head.name}</span>
                <span className="link-when text-3">{head.paused ? "Draft" : shortSchedule(head.cron)}</span>
              </div>
            </div>
          </Step>
          {steps.map((step, i) => (
            <LinkedStep
              key={step.id}
              step={step}
              n={i + 2}
              note={linkNote(step, steps[i - 1] ?? head, list)}
              reorder={reorder}
              isFirst={i === 0}
              isLast={i === steps.length - 1}
              onMove={(by) => edit(movedBy(ids, step.id, by))}
              onRemove={() => edit(ids.filter((id) => id !== step.id))}
            />
          ))}
        </StepLine>
        <Candidates
          all={list.filter((a) => a.id !== head.id && !ids.includes(a.id))}
          full={ids.length >= MAX_LINKS}
          onAdd={(id) => edit([...ids, id])}
        />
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
        <Button
          className="btn btn-primary"
          busy={saving}
          disabled={unchanged}
          // A step runs on the first one's schedule: its Full access must have been allowed.
          onClick={() => gate.ask(asksFullAccess(saved, steps) ? "full" : "edit", () => void save())}
        >
          Save
        </Button>
      </div>
      {gate.dialog}
    </>
  );
}

interface LinkedStepProps {
  step: Automation;
  n: number;
  note: string | null;
  reorder: Reorder;
  isFirst: boolean;
  isLast: boolean;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

function LinkedStep({ step, n, note, reorder, isFirst, isLast, onMove, onRemove }: LinkedStepProps) {
  // Says which one each button is for.
  const name = useId();

  const move = (by: -1 | 1, off: boolean) => (e: MouseEvent<HTMLButtonElement>) => {
    if (off) return;
    const button = e.currentTarget;
    // Moving the row can take the focus off it.
    flushSync(() => onMove(by));
    button.focus();
  };

  return (
    <Step ref={reorder.register(step.id)} className={`is-movable${reorder.classes(step.id)}`} {...reorder.grab(step.id)}>
      <StepNumber n={n} />
      <div className="link-step">
        <div className="link-step-line">
          <span id={name} className="truncate">
            {step.name}
          </span>
          <AutomationModel automation={step} />
          <span className="link-step-actions">
            <IconButton label="Move up" size="sm" aria-describedby={name} aria-disabled={isFirst} onClick={move(-1, isFirst)}>
              <ArrowUp size={13} />
            </IconButton>
            <IconButton label="Move down" size="sm" aria-describedby={name} aria-disabled={isLast} onClick={move(1, isLast)}>
              <ArrowDown size={13} />
            </IconButton>
            <IconButton
              label="Remove"
              size="sm"
              aria-describedby={name}
              onClick={(e) => {
                window.setTimeout(focusBeside(e.currentTarget));
                onRemove();
              }}
            >
              <X size={13} />
            </IconButton>
          </span>
        </div>
        {note && <p className="link-step-note text-3">{note}</p>}
      </div>
    </Step>
  );
}

interface CandidatesProps {
  /** The other automations not picked yet. */
  all: Automation[];
  full: boolean;
  onAdd: (id: string) => void;
}

function Candidates({ all, full, onAdd }: CandidatesProps) {
  const [query, setQuery] = useState("");
  const searchable = !full && all.length > SEARCH_OVER;
  // Above the sheet's own Esc only while there is something to clear.
  useEscape(() => setQuery(""), searchable && query !== "");
  const shown = searchable ? all.filter((a) => hasWords(a.name, query)) : all;

  const note = full ? `${MAX_LINKS} at most` : all.length === 0 ? "No more automations" : shown.length === 0 ? "No automations match" : null;

  return (
    <SettingsPanel title="Add">
      {searchable && <SearchField value={query} label="Search automations" placeholder="Search" onChange={setQuery} />}
      {note ? (
        <p className="settings-note" role="status">
          {note}
        </p>
      ) : (
        <HoverList>
          <ul className="link-candidates list-section">
            {shown.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className="link-candidate hover-item"
                  onClick={(e) => {
                    // The row goes once it is picked.
                    window.setTimeout(focusBeside(e.currentTarget));
                    onAdd(a.id);
                  }}
                >
                  <Plus size={14} />
                  <span className="truncate">{a.name}</span>
                  <ProjectChip folders={targetsOf(a)} />
                  <span className="link-when text-3">{a.paused ? "Draft" : "Ready"}</span>
                </button>
              </li>
            ))}
          </ul>
        </HoverList>
      )}
    </SettingsPanel>
  );
}
