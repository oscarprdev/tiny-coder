import { Play, Square, Trash2, X } from "lucide-react";
import { formOf, stepsProgress } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { MenuItem } from "../ui/Menu";
import { useMoreMenu } from "../ui/MoreMenu";
import { Sheet } from "../ui/Sheet";
import { AutomationComposer } from "./AutomationComposer";
import { LinkItem } from "./AutomationMenu";
import { LinkedList } from "./LinkedAutomations";
import { useMinute } from "./parts";
import { RunHistory, StateNow } from "./RunHistory";
import { useAutomationActions } from "./useAutomationActions";
import { useAutomationForm } from "./useAutomationForm";

/** The automation picked: its form, what it is doing, what runs after it and its runs. One opened from it lies over it. */
export function AutomationDialog() {
  const automation = useAutomations((s) => s.list?.find((a) => a.id === s.open));
  const over = useAutomations((s) => s.list?.find((a) => a.id === s.openOver));
  const close = useAutomations((s) => s.close);
  const closeOver = useAutomations((s) => s.closeOver);
  if (!automation) return null;
  return (
    <>
      <Sheet key={automation.id} label={automation.name} first onClose={close}>
        {(fade) => <Content automation={automation} close={fade} />}
      </Sheet>
      {over && (
        // Not a new one for each: closing it gives the focus back to what opened it, in the first.
        <Sheet label={over.name} onClose={closeOver}>
          {(fade) => <Content key={over.id} automation={over} close={fade} />}
        </Sheet>
      )}
    </>
  );
}

function Content({ automation, close }: { automation: Automation; close: () => void }) {
  const now = useMinute();
  const { form, update, submit, reset, problem, saving, changed, hasFolder } = useAutomationForm(automation.id, formOf(automation));
  const actions = useAutomationActions(automation);
  const menu = useMoreMenu(
    (pick) => (
      <>
        <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
        <LinkItem id={automation.id} pick={pick} />
      </>
    ),
    "md",
  );
  // At once: the thread takes the window, and nothing of the dialog should lie over it.
  const closeNow = useAutomations((s) => s.close);
  const openReport = useAutomations((s) => s.openReport);
  const selectThread = useWorkspace((s) => s.selectThread);
  const shrinkPanel = useUi((s) => s.shrinkPanel);

  const complete = form.name.trim() !== "" && form.prompt.trim() !== "" && hasFolder;
  const save = async () => {
    if (!changed || !complete) return;
    if (await submit()) close();
  };

  return (
    <>
      <header className="automation-dialog-head">
        <input
          className="automation-name-field"
          aria-label="Name"
          value={form.name}
          maxLength={60}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={problem?.field === "name" || undefined}
          placeholder="Name"
          onChange={(e) => update({ name: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void save();
          }}
        />
        {actions.running && (
          <Button
            className="btn btn-sm"
            icon={<Square size={13} />}
            busy={actions.stopping}
            disabled={!actions.canStop}
            onClick={actions.stop}
          >
            Stop
          </Button>
        )}
        {actions.canRun && (
          <Button
            className="btn btn-sm"
            icon={<Play size={13} />}
            busy={actions.busy === "run"}
            // It runs what is saved, which is not what shows.
            disabled={changed}
            title={changed ? "Save your changes first" : undefined}
            onClick={actions.runNow}
          >
            Run now
          </Button>
        )}
        {menu.more}
        <IconButton label="Close" shortcut="Esc" onClick={close}>
          <X size={15} />
        </IconButton>
      </header>
      <FadeScroll className="automation-dialog-body" padding={20} top={0}>
        <div className="automation-edit">
          <AutomationComposer form={form} update={update} problem={problem} saved={automation} onSubmit={() => void save()} />
          <footer className="automation-edit-actions">
            <StateNow automation={automation} now={now} />
            {changed && <span className="text-3">Unsaved changes</span>}
            <button
              type="button"
              className="btn"
              onClick={() => {
                reset();
                close();
              }}
            >
              Cancel
            </button>
            <Button className="btn btn-primary" busy={saving} disabled={!changed || !complete} onClick={() => void save()}>
              Save
            </Button>
          </footer>
        </div>
        <LinkedSection automation={automation} />
        <RunHistory
          automation={automation}
          onOpenReport={(run) => openReport(automation.id, run)}
          onOpenThread={(threadId) => {
            closeNow();
            void selectThread(threadId);
            // After it: the panel on screen is then that thread's own.
            shrinkPanel();
          }}
        />
      </FadeScroll>
      {actions.dialog}
    </>
  );
}

/** What runs after it, always in sight. Without any, the way in is the menu. */
function LinkedSection({ automation }: { automation: Automation }) {
  const list = useAutomations((s) => s.list) ?? [];
  const openWorkflow = useAutomations((s) => s.openWorkflow);
  const steps = stepsProgress(automation, list);
  if (steps.length === 0) return null;
  return (
    <section>
      <div className="linked-head">
        <h3>Linked automations</h3>
        <button type="button" className="btn btn-sm" aria-haspopup="dialog" onClick={() => openWorkflow(automation.id)}>
          Edit
        </button>
      </div>
      <HoverList>
        <LinkedList steps={steps} />
      </HoverList>
    </section>
  );
}
