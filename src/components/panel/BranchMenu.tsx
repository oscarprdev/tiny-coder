import { useState, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, GitBranch, Plus } from "lucide-react";
import { useGit, type GitProjectState } from "../../store/git";
import { useWorkspace } from "../../store/workspace";
import { HoverList } from "../ui/HoverList";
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
  const selectBranch = useWorkspace((s) => s.selectBranch);
  const menu = useMenuAnchor();
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);

  const current = git.overview?.branch ?? null;
  const label = current ?? (git.overview?.headShort ? `Detached at ${git.overview.headShort}` : "Branch");
  const query = filter.trim();
  const branches = (git.overview?.branches ?? []).filter((b) => b.toLowerCase().includes(query.toLowerCase()));
  const canCreate = query.length > 0 && !(git.overview?.branches ?? []).includes(query);

  const close = () => {
    menu.close();
    setFilter("");
  };

  // Same as opening a thread in the sidebar: the screen swaps to the branch's thread (a new one when it
  // has none) at once, and the checkout follows.
  const open = (branch: string) => {
    close();
    void selectBranch(projectId, branch);
  };
  const create = async (name: string) => {
    const ok = await createBranch(projectId, name);
    if (ok) await selectBranch(projectId, name);
    return ok;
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
                if (canCreate) void run(() => create(query));
                else if (branches[0]) open(branches[0]);
              }}
            />
          </div>
          {canCreate && (
            <>
              <MenuItem
                icon={<Plus size={14} />}
                label={`Create branch “${query}”`}
                disabled={busy}
                onSelect={() => void run(() => create(query))}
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
                  onSelect={() => open(b)}
                />
              ))
            )}
          </HoverList>
        </Menu>
      )}
    </>
  );
}
