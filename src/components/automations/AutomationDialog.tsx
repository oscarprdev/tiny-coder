import { CalendarClock, Pause, Play, Square, Trash2, X } from "lucide-react";
import { formOf } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { BookmarkItem, BookmarkMark, useMoreMenu } from "../ui/MoreMenu";
import { Sheet } from "../ui/Sheet";
import { AutomationComposer } from "./AutomationComposer";
import { IconPicker } from "./AutomationIcon";
import { useMinute } from "./parts";
import { RunHistory, StateNow } from "./RunHistory";
import { useAutomationActions } from "./useAutomationActions";
import { useAutomationForm } from "./useAutomationForm";

/** The automation picked in the panel: its form, what it is doing and its runs. */
export function AutomationDialog() {
  const automation = useAutomations((s) => s.list?.find((a) => a.id === s.open));
  const close = useAutomations((s) => s.close);
  if (!automation) return null;
  return (
    <Sheet key={automation.id} label={automation.name} under="nothing" onClose={close}>
      {(fade) => <Content automation={automation} close={fade} />}
    </Sheet>
  );
}

function Content({ automation, close }: { automation: Automation; close: () => void }) {
  const now = useMinute();
  const { form, update, submit, reset, problem, saving, changed, hasFolder } = useAutomationForm(automation.id, formOf(automation));
  const actions = useAutomationActions(automation);
  const menu = useMoreMenu(
    (pick) => (
      <>
        <BookmarkItem on={actions.bookmarked} onSelect={pick(actions.toggleBookmark)} />
        <MenuSeparator />
        <MenuItem icon={<Trash2 size={14} />} label="Delete" danger onSelect={pick(actions.askDelete)} />
      </>
    ),
    "md",
  );
  // At once: the thread takes the window, and nothing of the dialog should lie over it.
  const closeNow = useAutomations((s) => s.close);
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
        {/* Its state is told in words under the form. */}
        <IconPicker icon={form.icon} onPick={(icon) => update({ icon })} />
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
        <Button
          className="btn btn-sm"
          icon={actions.paused ? <CalendarClock size={13} /> : <Pause size={13} />}
          busy={actions.busy === "pause"}
          onClick={actions.togglePaused}
        >
          {actions.paused ? "Resume" : "Pause"}
        </Button>
        {actions.bookmarked && <BookmarkMark />}
        {menu.more}
        <IconButton label="Close" shortcut="Esc" onClick={close}>
          <X size={15} />
        </IconButton>
      </header>
      <FadeScroll className="automation-dialog-body" padding={20} top={0}>
        <div className="automation-edit">
          <AutomationComposer form={form} update={update} problem={problem} onSubmit={() => void save()} />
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
        <RunHistory
          automation={automation}
          onOpenThread={(threadId) => {
            closeNow();
            shrinkPanel();
            void selectThread(threadId);
          }}
        />
      </FadeScroll>
      {actions.dialog}
    </>
  );
}
