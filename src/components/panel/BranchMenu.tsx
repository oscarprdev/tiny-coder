import { useState, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, GitBranch, Plus, Trash2 } from "lucide-react";
import { useGit, type GitProjectState } from "../../store/git";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { DeleteBranchDialog } from "./DeleteBranchDialog";
import { Menu, MenuItem, MenuLabel, MenuSeparator, useMenuAnchor } from "../ui/Menu";
import { Spinner } from "../ui/Spinner";

export interface BranchTriggerProps {
  label: string;
  disabled: boolean;
  onClick: (e: MouseEvent) => void;
}

interface BranchMenuProps {
  projectId: string;
  git: GitProjectState;
  /** Custom trigger; the default is the compact pill used in the Changes bar. */
  renderTrigger?: (props: BranchTriggerProps) => ReactNode;
}

export function BranchMenu({ projectId, git, renderTrigger }: BranchMenuProps) {
  const createBranch = useGit((s) => s.createBranch);
  const switchBranch = useGit((s) => s.switchBranch);
  const menu = useMenuAnchor();
  const [filter, setFilter] = useState("");
  /** The branch being switched to or created. */
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const current = git.overview?.branch ?? null;
  const label = current ?? (git.overview?.headShort ? `Detached at ${git.overview.headShort}` : "Branch");
  const query = filter.trim();
  const branches = (git.overview?.branches ?? []).filter((b) => b.toLowerCase().includes(query.toLowerCase()));
  const canCreate = query.length > 0 && !(git.overview?.branches ?? []).includes(query);

  const close = () => {
    menu.close();
    setFilter("");
  };

  const run = async (name: string, work: () => Promise<boolean>) => {
    if (busy !== null) return;
    setBusy(name);
    const ok = await work();
    setBusy(null);
    if (ok) close();
  };

  const trigger: BranchTriggerProps = {
    label,
    disabled: !git.overview || busy !== null,
    onClick: (e) => menu.openAt(e),
  };

  return (
    <>
      {renderTrigger ? (
        renderTrigger(trigger)
      ) : (
        <button
          type="button"
          className="branch-btn"
          disabled={trigger.disabled}
          onClick={trigger.onClick}
          title="Branch"
        >
          <GitBranch size={14} className="text-2" />
          <span className="truncate">{label}</span>
          <ChevronDown size={13} className="text-3" />
        </button>
      )}

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={close} width={280}>
          <div className="menu-input">
            <input
              autoFocus
              value={filter}
              placeholder="Find or create branch"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                if (canCreate) void run(query, () => createBranch(projectId, query));
                else if (branches[0]) {
                  const first = branches[0];
                  void run(first, () => switchBranch(projectId, first));
                }
              }}
            />
          </div>
          {canCreate && (
            <>
              <MenuItem
                icon={busy === query ? <Spinner size={14} /> : <Plus size={14} />}
                label={`Create branch “${query}”`}
                disabled={busy !== null}
                onSelect={() => void run(query, () => createBranch(projectId, query))}
              />
              <MenuSeparator />
            </>
          )}
          <MenuLabel>Branches</MenuLabel>
          <HoverList className="menu-scroll">
            {branches.length === 0 ? (
              <div className="menu-empty">No match</div>
            ) : (
              branches.map((b) => (
                <MenuItem
                  key={b}
                  icon={busy === b ? <Spinner size={14} /> : b === current ? <Check size={14} /> : null}
                  label={b}
                  checked={b === current}
                  disabled={busy !== null}
                  action={
                    // Git cannot delete the checked-out branch.
                    b === current ? undefined : (
                      <IconButton
                        size="sm"
                        label="Delete branch"
                        className="is-danger"
                        disabled={busy !== null}
                        onClick={() => {
                          close();
                          setDeleting(b);
                        }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    )
                  }
                  onSelect={() => void run(b, () => switchBranch(projectId, b))}
                />
              ))
            )}
          </HoverList>
        </Menu>
      )}

      {deleting && <DeleteBranchDialog projectId={projectId} branch={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}
