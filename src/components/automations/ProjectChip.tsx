import type { CSSProperties } from "react";
import { placesLabel, type Folder } from "../../lib/automations";
import { projectColors } from "../../lib/projectColors";
import type { Project } from "../../lib/types";
import { useWorkspace } from "../../store/workspace";
import { useCutTooltip, useTooltip } from "../ui/Tooltip";
import { usePlace } from "./parts";

/** Worked out once for each list the store has, not for each chip. */
const known = new WeakMap<Project[], Map<string, number>>();
function colorOf(projects: Project[], id: string): number | undefined {
  let colors = known.get(projects);
  if (!colors) known.set(projects, (colors = projectColors(projects)));
  return colors.get(id);
}

/** A chip for each place, where there is room for them. A project has one target at most. */
export const ProjectChips = ({ folders }: { folders: Folder[] }) =>
  folders.map((folder) => <ProjectChip key={folder.projectId} folders={[folder]} />);

/**
 * Where an automation or a run is, in the first project's colour, and how many more places after
 * it. A project that is gone has no colour. `folders` is never empty.
 */
export function ProjectChip({ folders }: { folders: Folder[] }) {
  const place = usePlace();
  const color = useWorkspace((s) => colorOf(s.projects, folders[0]?.projectId ?? ""));
  const { name, more, all } = placesLabel(folders.map(place));
  // One is told when it is cut; several always are, as only the first shows.
  const cut = useCutTooltip(name);
  const every = useTooltip(all);
  const { handlers, tooltip } = more ? every : cut;
  const style = color && {
    "--project": `var(--project-${color})`,
    "--project-fill": `var(--project-${color}-fill)`,
  };
  return (
    <span
      className="project-chip"
      style={style ? (style as CSSProperties) : undefined}
      {...handlers}
    >
      <span className="truncate">{name}</span>
      {more && <span className="project-more">{more}</span>}
      {tooltip}
    </span>
  );
}
