import type { ReactElement, ReactNode } from "react";
import { CalendarClock } from "lucide-react";
import { useAutomations } from "../../store/automations";
import { useWorkspace } from "../../store/workspace";
import { FadeScroll } from "../ui/FadeScroll";
import { ReadError } from "../ui/ReadError";
import { Loading } from "../ui/Skeleton";
import { AutomationRowSkeleton } from "./AutomationRow";

interface AutomationRowsProps {
  toolbar?: ReactNode;
  /** What shows when there are automations but no rows. */
  empty: ReactNode;
  /** The rows. */
  children: ReactElement[];
}

/** A list of the panel: its toolbar, and its rows or what stands for them. */
export function AutomationRows({ toolbar, empty, children }: AutomationRowsProps) {
  const pending = usePending();

  return (
    <>
      {toolbar && <div className="automations-toolbar">{toolbar}</div>}
      <FadeScroll hover className="automations-list" padding={12} top={4}>
        {pending ?? (children.length > 0 ? <ul className="automation-rows list-section">{children}</ul> : empty)}
      </FadeScroll>
    </>
  );
}

/** What stands for a list while there are no automations to make it from, else null. */
function usePending(): ReactNode {
  const list = useAutomations((s) => s.list);
  const error = useAutomations((s) => s.error);
  const load = useAutomations((s) => s.load);
  const loaded = useWorkspace((s) => s.loaded);
  if (list === null && error) return <ReadError message={error} onRetry={() => void load()} />;
  if (list === null || !loaded) {
    return (
      <Loading label="Loading automations">
        <ul className="automation-rows list-section">
          {[140, 180, 120].map((width) => (
            <AutomationRowSkeleton key={width} width={width} />
          ))}
        </ul>
      </Loading>
    );
  }
  if (list.length > 0) return null;
  return (
    <div className="panel-empty">
      <CalendarClock size={22} className="text-3" />
      <p>No automations</p>
      <p className="text-3">Write a prompt, or start from a template.</p>
    </div>
  );
}
