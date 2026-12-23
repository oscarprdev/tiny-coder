import { useRef, type ReactNode } from "react";
import { Bookmark, BookmarkMinus, Ellipsis } from "lucide-react";
import { focusBeside } from "../../lib/focusBeside";
import { IconButton } from "./IconButton";
import { Menu, MenuItem, useMenuAnchor } from "./Menu";

/** Closes the menu, then does it. */
export type PickItem = (action: () => void) => () => void;

/** The 3 dots of a row or a card. A right-click on the whole of it opens the same menu at the pointer. */
export function useMoreMenu(items: (pick: PickItem) => ReactNode, size: "sm" | "md" = "sm", className?: string) {
  const { anchor, openAt, close } = useMenuAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const pick: PickItem = (action) => () => {
    // It may take the row or card off its list. React has drawn that by the time this runs.
    window.setTimeout(focusBeside(button.current));
    close();
    action();
  };
  return {
    onContextMenu: (e: React.MouseEvent) => {
      // React also sends those of its menu and dialogs, which are on the body.
      if (e.currentTarget.contains(e.target as Node)) openAt(e, "pointer");
    },
    /** The button, with its menu while it is open. */
    more: (
      <>
        <IconButton
          ref={button}
          label="More"
          size={size}
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          onClick={(e) => openAt(e)}
        >
          <Ellipsis size={size === "sm" ? 14 : 15} />
        </IconButton>
        {anchor && (
          <Menu anchor={anchor} align="end" width={180} className={className} onClose={close}>
            {items(pick)}
          </Menu>
        )}
      </>
    ),
  };
}

export function BookmarkItem({ on, onSelect }: { on: boolean; onSelect: () => void }) {
  return (
    <MenuItem
      icon={on ? <BookmarkMinus size={14} /> : <Bookmark size={14} />}
      label={on ? "Remove bookmark" : "Bookmark"}
      onSelect={onSelect}
    />
  );
}

export function BookmarkMark() {
  return <Bookmark size={12} fill="currentColor" className="bookmark-mark" role="img" aria-label="Bookmarked" />;
}
