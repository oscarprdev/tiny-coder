import { useState, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, GitBranch, Plus, Trash2 } from "lucide-react";
import { useGit, type GitProjectState } from "../../store/git";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { DeleteBranchDialog } from "./DeleteBranchDialog";
import { Menu, MenuItem, MenuLabel, MenuSeparator, useMenuAnchor } from "../ui/Menu";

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
  const [busy, setBusy] = useState(false);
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

  const run = async (work: () => Promise<boolean>) => {
    setBusy(true);
    const ok = await work();
    setBusy(false);
    if (ok) close();
  };

  const trigger: BranchTriggerProps = {
    label,
    disabled: !git.overview || busy,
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
                if (canCreate) void run(() => createBranch(projectId, query));
                else if (branches[0]) {
                  const first = branches[0];
                  void run(() => switchBranch(projectId, first));
                }
              }}
            />
          </div>
          {canCreate && (
            <>
              <MenuItem
                icon={<Plus size={14} />}
                label={`Create branch “${query}”`}
                disabled={busy}
                onSelect={() => void run(() => createBranch(projectId, query))}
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
                  icon={b === current ? <Check size={14} /> : null}
                  label={b}
                  checked={b === current}
                  disabled={busy}
                  action={
                    // Git cannot delete the checked-out branch.
                    b === current ? undefined : (
                      <IconButton
                        size="sm"
                        label="Delete branch"
                        className="is-danger"
                        disabled={busy}
                        onClick={() => {
                          close();
                          setDeleting(b);
                        }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    )
                  }
                  onSelect={() => void run(() => switchBranch(projectId, b))}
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
