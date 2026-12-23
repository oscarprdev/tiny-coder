import { useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { CustomAction } from "../../lib/types";
import { useCustomActions } from "../../store/customActions";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { CustomActionSheet } from "./CustomActionSheet";
import { SettingList, SettingRow, SettingsPage } from "./parts";

export function CustomActionsSection() {
  const items = useCustomActions((s) => s.items);
  const failed = useCustomActions((s) => s.failed);
  const load = useCustomActions((s) => s.load);
  /** The dialog that is open: of a new action, or of one to change. */
  const [editing, setEditing] = useState<CustomAction | "new" | null>(null);
  const [deleting, setDeleting] = useState<CustomAction | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SettingsPage title="Custom actions" lead="Your own commands, in the overview's Quick actions.">
      {items ? (
        <>
          {items.length > 0 ? (
            <SettingList>
              {items.map((action) => (
                <ActionRow
                  key={action.id}
                  action={action}
                  onEdit={() => setEditing(action)}
                  onDelete={() => setDeleting(action)}
                />
              ))}
            </SettingList>
          ) : (
            <p className="settings-note">No actions yet.</p>
          )}
          <div className="settings-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing("new")}>
              New action
            </button>
          </div>
        </>
      ) : failed ? (
        <ReadError message="Couldn't read your actions" onRetry={() => void load()} />
      ) : (
        <ActionsSkeleton />
      )}

      {editing && (
        <CustomActionSheet action={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      {deleting && <DeleteDialog action={deleting} onClose={() => setDeleting(null)} />}
    </SettingsPage>
  );
}

interface ActionRowProps {
  action: CustomAction;
  onEdit: () => void;
  onDelete: () => void;
}

function ActionRow({ action, onEdit, onDelete }: ActionRowProps) {
  const [firstLine] = action.command.split("\n");
  return (
    <SettingRow label={action.title} hint={<span className="custom-action-command truncate">{firstLine}</span>}>
      {() => (
        <>
          <IconButton label={`Edit ${action.title}`} onClick={onEdit}>
            <Pencil size={13} />
          </IconButton>
          <IconButton label={`Delete ${action.title}`} onClick={onDelete}>
            <Trash2 size={13} />
          </IconButton>
        </>
      )}
    </SettingRow>
  );
}

function DeleteDialog({ action, onClose }: { action: CustomAction; onClose: () => void }) {
  const remove = useCustomActions((s) => s.remove);
  const [busy, setBusy] = useState(false);

  return (
    <ConfirmDialog
      title="Delete action?"
      body={`“${action.title}” leaves Quick actions.`}
      confirmLabel="Delete"
      danger
      busy={busy}
      onConfirm={() => {
        setBusy(true);
        void remove(action.id).then(onClose);
      }}
      onClose={onClose}
    />
  );
}

function ActionsSkeleton() {
  return (
    <Loading label="Loading your actions">
      <SettingList>
        {["72px", "104px"].map((width) => (
          <div key={width} className="setting-row">
            <span className="setting-text">
              <SkeletonText widths={[width, "180px"]} line={18} />
            </span>
          </div>
        ))}
      </SettingList>
    </Loading>
  );
}
