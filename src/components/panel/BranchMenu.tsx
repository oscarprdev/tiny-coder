import { useState } from "react";
import { Check, ChevronDown, GitBranch, Plus } from "lucide-react";
import { useGit, type GitProjectState } from "../../store/git";
import { Menu, MenuItem, MenuLabel, MenuSeparator, useMenuAnchor } from "../ui/Menu";

export function BranchMenu({ projectId, git }: { projectId: string; git: GitProjectState }) {
  const switchBranch = useGit((s) => s.switchBranch);
  const createBranch = useGit((s) => s.createBranch);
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

  const run = async (work: () => Promise<boolean>) => {
    setBusy(true);
    const ok = await work();
    setBusy(false);
    if (ok) close();
  };

  return (
    <>
      <button
        type="button"
        className="branch-btn"
        disabled={!git.overview || busy}
        onClick={(e) => menu.openAt(e)}
        title="Switch or create a branch"
      >
        <GitBranch size={14} className="text-2" />
        <span className="truncate">{label}</span>
        <ChevronDown size={13} className="text-3" />
      </button>

      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={close} width={280}>
          <div className="menu-input">
            <input
              autoFocus
              value={filter}
              placeholder="Find or create a branch"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                if (canCreate) void run(() => createBranch(projectId, query));
                else if (branches[0] && branches[0] !== current) void run(() => switchBranch(projectId, branches[0]!));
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
          <MenuLabel>Local branches</MenuLabel>
          <div className="menu-scroll">
            {branches.length === 0 ? (
              <div className="menu-empty">No branches match</div>
            ) : (
              branches.map((b) => (
                <MenuItem
                  key={b}
                  icon={b === current ? <Check size={14} /> : null}
                  label={b}
                  checked={b === current}
                  disabled={busy}
                  onSelect={() => (b === current ? close() : void run(() => switchBranch(projectId, b)))}
                />
              ))
            )}
          </div>
        </Menu>
      )}
    </>
  );
}
