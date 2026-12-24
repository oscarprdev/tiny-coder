import { Fragment } from "react";
import { Workflow } from "lucide-react";
import { stepLabel, workflowProgress, workflowsOf, type StepProgress } from "../../lib/automations";
import { useAutomations } from "../../store/automations";
import { StatusMark } from "../ui/StatusMark";
import { AutomationRow } from "./AutomationRow";
import { AutomationRows } from "./AutomationRows";
import { RunProgress, RUNS, runTook, STATES, useMinute, useScheduledRow } from "./parts";
import { useOpenThread } from "./RowActions";
import { DRAFT } from "./StatusBadge";
import { Step, StepLine, StepNumber } from "./StepLine";

/** The automations that others run after, each with its steps and how the last firing went. */
export function WorkflowList() {
  const list = useAutomations((s) => s.list) ?? [];
  const linking = useAutomations((s) => s.workflow);
  const openWorkflow = useAutomations((s) => s.openWorkflow);
  const now = useMinute();
  const row = useScheduledRow(now);

  return (
    <AutomationRows
      empty={
        <div className="panel-empty">
          <Workflow size={22} className="text-3" />
          <p>No workflows yet</p>
          <p className="text-3">Link automations from their menu to run one after another.</p>
        </div>
      }
    >
      {workflowsOf(list).map((head) => {
        const progress = workflowProgress(head, list);
        const label = stepLabel(progress);
        const running = progress.steps.find((s) => s.state === "running")?.run;
        const scheduled = row(head);
        const { state } = progress;
        const idle = head.paused ? DRAFT : STATES.scheduled;
        const mark = state === null ? idle : state === "completed" ? RUNS.completed : STATES[state];
        return (
          <Fragment key={head.id}>
            <AutomationRow
              automation={head}
              mark={mark}
              {...scheduled}
              note={label ?? scheduled.note}
              detail={
                label && running ? (
                  <>
                    <span>{label}</span>
                    <RunProgress run={running} />
                  </>
                ) : (
                  scheduled.detail
                )
              }
              selected={linking === head.id}
              onOpen={() => openWorkflow(head.id)}
            />
            <li className="workflow-steps">
              <StepLine>
                {progress.steps.map((step, i) => (
                  <WorkflowStep key={step.automation.id} step={step} n={i + 1} />
                ))}
              </StepLine>
            </li>
          </Fragment>
        );
      })}
    </AutomationRows>
  );
}

/** One line of a workflow. It opens what there is: the thread while it runs, its report, else itself. */
function WorkflowStep({ step: { automation, state, run }, n }: { step: StepProgress; n: number }) {
  const openThread = useOpenThread();
  const openReport = useAutomations((s) => s.openReport);
  const openDialog = useAutomations((s) => s.openDialog);

  const open = () => {
    if (!run) openDialog(automation.id);
    else if (run.status !== "running") openReport(automation.id, run);
    else if (run.threadId) openThread(run.threadId);
  };

  return (
    <Step>
      {state ? <StatusMark {...RUNS[state]} size={18} /> : <StepNumber n={n} />}
      <button type="button" className="workflow-step hover-item" onClick={open}>
        <span className="truncate">{automation.name}</span>
        {!state && <span className="sr-only">, not reached</span>}
        <span className="workflow-step-took text-3">{state === "running" ? "Running" : run && runTook(run)}</span>
      </button>
    </Step>
  );
}
