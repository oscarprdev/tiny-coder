import { useId, type ReactNode } from "react";
import type { Folder } from "../../lib/automations";
import type { Automation } from "../../lib/types";
import { useUi } from "../../store/ui";
import { Skeleton } from "../ui/Skeleton";
import { StatusMark, type Status } from "../ui/StatusMark";
import { useAutomationMenu } from "./AutomationMenu";
import { AutomationModel } from "./parts";
import { ProjectChip } from "./ProjectChip";
import { RunStop } from "./RowActions";

interface AutomationRowProps {
  automation: Automation;
  mark: Status;
  /** Where the automation, or the run, is. */
  folders: Folder[];
  /** After the project while the panel is collapsed. */
  note: string;
  /** What takes its place while expanded. A string is cut when it doesn't fit. */
  detail: ReactNode;
  selected: boolean;
  onOpen: () => void;
}

/** A row of the panel's lists: one line, with more on it while the panel is expanded. */
export function AutomationRow({ automation, mark, folders, note, detail, selected, onOpen }: AutomationRowProps) {
  const expanded = useUi((s) => s.automationsExpanded);
  const menu = useAutomationMenu(automation);
  // Tells apart for a screen reader rows of the same name, as runs of one automation are.
  const about = useId();

  return (
    <li className={`automation-row hover-item${selected ? " is-selected" : ""}`} onContextMenu={menu.onContextMenu}>
      {/* Its hit area is the whole row; what has its own lies over it. */}
      <button type="button" className="automation-open" aria-haspopup="dialog" aria-describedby={about} onClick={onOpen}>
        <span className="automation-mark">
          <StatusMark {...mark} />
        </span>
        <span className="automation-name truncate">{automation.name}</span>
      </button>
      <span className="automation-places" onClick={onOpen}>
        <ProjectChip folders={folders} />
      </span>
      {expanded ? (
        <>
          <span id={about} className="automation-when">
            {typeof detail === "string" ? <span className="truncate">{detail}</span> : detail}
          </span>
          <AutomationModel automation={automation} />
        </>
      ) : (
        <span id={about} className="automation-aside">
          {note}
        </span>
      )}
      <div className="automation-actions">
        <RunStop automation={automation} labelled={expanded} />
        {menu.more}
      </div>
      {menu.dialog}
    </li>
  );
}

/** What stands for a row while it is read, in the same boxes. */
export function AutomationRowSkeleton({ width }: { width: number }) {
  const expanded = useUi((s) => s.automationsExpanded);

  return (
    <li className="automation-row">
      <span className="automation-open">
        <span className="automation-mark">
          <Skeleton width={16} height={16} round />
        </span>
        <span className="automation-name skeleton-line">
          <Skeleton width={width} />
        </span>
      </span>
      <span className="automation-places">
        <Skeleton width={80} height={20} round />
      </span>
      {expanded ? (
        <>
          <span className="automation-when skeleton-line">
            <Skeleton width={150} />
          </span>
          <span className="automation-model skeleton-line">
            <Skeleton width={130} />
          </span>
        </>
      ) : (
        <span className="automation-aside skeleton-line">
          <Skeleton width={40} />
        </span>
      )}
      <span className="automation-actions">
        {(expanded ? [54, 58, 22] : [22, 22, 22]).map((button, i) => (
          <Skeleton key={i} width={button} height={expanded && i < 2 ? 24 : 22} />
        ))}
      </span>
    </li>
  );
}
