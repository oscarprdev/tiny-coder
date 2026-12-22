import { memo, useState } from "react";
import { ChevronRight, Circle, CircleCheck } from "lucide-react";
import type { SubTask } from "../../lib/types";
import { Collapse } from "../ui/Collapse";
import { Spinner } from "../ui/Spinner";

/** The agent's checklist: what is done, what it is on and what is left. */
export const TaskList = memo(function TaskList({ tasks, live }: { tasks: SubTask[]; live: boolean }) {
  const [open, setOpen] = useState(true);
  const done = tasks.filter((t) => t.status === "completed").length;
  return (
    <section className="task-list" aria-label="Tasks">
      <button type="button" className="fold-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>Tasks</span>
        <span className="text-3">
          {done}/{tasks.length}
        </span>
        <ChevronRight size={14} className="fold-chevron" />
      </button>
      <Collapse open={open}>
        <ul className="task-rows">
          {tasks.map((task) => (
            <li key={task.id} className={`task-row is-${task.status}`}>
              <span className="step-icon">
                {task.status === "completed" ? (
                  <CircleCheck size={15} />
                ) : task.status === "inProgress" && live ? (
                  <Spinner size={14} />
                ) : (
                  <Circle size={15} />
                )}
              </span>
              <span>{task.title}</span>
            </li>
          ))}
        </ul>
      </Collapse>
    </section>
  );
});
