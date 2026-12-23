import { useRef } from "react";
import { X } from "lucide-react";
import { MarkdownEditor } from "../git/MarkdownEditor";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";

interface DescriptionSheetProps {
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  /** True once there is nothing left to send. */
  onSave: () => Promise<boolean>;
  /** Forgets what was typed. */
  onDiscard: () => void;
  onClose: () => void;
}

/**
 * The description's editor, over the pull request's dialog. Esc, a click outside and the X keep what
 * was typed; Cancel forgets it.
 */
export function DescriptionSheet({ value, busy, onChange, onSave, onDiscard, onClose }: DescriptionSheetProps) {
  /** Cancel was pressed. Forgotten once it is gone, or the old text would show while it fades. */
  const discarded = useRef(false);

  return (
    <Sheet
      label="Edit description"
      onClose={() => {
        if (discarded.current) onDiscard();
        onClose();
      }}
    >
      {(close) => {
        const submit = async () => {
          if (!busy && (await onSave())) close();
        };
        return (
          <>
            <header className="pull-head">
              <div className="pull-title">
                <h3 className="truncate">Edit description</h3>
                <div className="flex-1" />
                <IconButton label="Close" shortcut="Esc" onClick={close}>
                  <X size={15} />
                </IconButton>
              </div>
            </header>
            <div className="description-sheet">
              <MarkdownEditor
                label="Description"
                value={value}
                placeholder="What changed and why"
                disabled={busy}
                autoFocus
                onChange={onChange}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) void submit();
                }}
              />
              <div className="dialog-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => {
                    discarded.current = true;
                    close();
                  }}
                >
                  Cancel
                </button>
                <Button className="btn btn-sm btn-primary" busy={busy} onClick={() => void submit()}>
                  Save
                  <kbd>⌘↩</kbd>
                </Button>
              </div>
            </div>
          </>
        );
      }}
    </Sheet>
  );
}
