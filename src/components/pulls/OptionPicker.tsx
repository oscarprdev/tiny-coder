import { useState, type CSSProperties } from "react";
import { Check, Plus } from "lucide-react";
import { FadeScroll } from "../ui/FadeScroll";
import { Menu, MenuItem, type MenuAnchor } from "../ui/Menu";
import { Loading, SkeletonText } from "../ui/Skeleton";

export interface Option {
  name: string;
  /** A label's colour: six hex digits. */
  color?: string;
  hint?: string;
}

/** A label's colour for the stylesheet. It is GitHub's data, not one of the app's tokens. */
export const labelStyle = (color: string) => ({ "--label": `#${color}` }) as CSSProperties;

interface OptionPickerProps {
  anchor: MenuAnchor;
  placeholder: string;
  /** Null while they are read. */
  options: Option[] | null;
  /** Why they couldn't be read. */
  error?: string | null;
  selected: string[];
  /** Also takes what was typed: GitHub may know names the list doesn't have. */
  allowOther?: boolean;
  onPick: (name: string) => void;
  onClose: () => void;
}

/** A menu to find people, labels or a branch in a long list. It stays open; the caller closes it. */
export function OptionPicker({ anchor, placeholder, options, error, selected, allowOther, onPick, onClose }: OptionPickerProps) {
  const [filter, setFilter] = useState("");
  const query = filter.trim();
  const lower = query.toLowerCase();
  const matches = (options ?? []).filter((o) => o.name.toLowerCase().includes(lower));
  const isOther = Boolean(allowOther) && query !== "" && !matches.some((o) => o.name.toLowerCase() === lower);
  const waiting = !options && !error;

  const pick = (name: string) => {
    setFilter("");
    onPick(name);
  };

  return (
    // The menu is placed once, for the height it opens with: a new one fits the list when it arrives.
    <Menu key={waiting ? "waiting" : "ready"} anchor={anchor} width={250} onClose={onClose}>
      <div className="menu-input">
        <input
          autoFocus
          value={filter}
          placeholder={placeholder}
          aria-label={placeholder}
          spellCheck={false}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            // The dialog under the menu has its own use for Enter.
            e.stopPropagation();
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const best = matches.find((o) => o.name.toLowerCase() === lower) ?? matches[0];
            if (best && query) pick(best.name);
            else if (isOther) pick(query);
          }}
        />
      </div>
      <FadeScroll hover className="menu-scroll">
        {matches.map((option) => (
          <MenuItem
            key={option.name}
            icon={selected.includes(option.name) ? <Check size={14} /> : null}
            label={
              <>
                {option.color && <span className="label-dot" style={labelStyle(option.color)} />}
                {option.name}
              </>
            }
            hint={option.hint}
            checked={selected.includes(option.name)}
            onSelect={() => pick(option.name)}
          />
        ))}
        {isOther && <MenuItem icon={<Plus size={14} />} label={`Use “${query}”`} onSelect={() => pick(query)} />}
        {waiting && !isOther && (
          <Loading label="Loading" className="menu-skeleton">
            <SkeletonText widths={["55%", "70%", "45%"]} line={28} />
          </Loading>
        )}
        {!waiting && matches.length === 0 && !isOther && (
          <div className="menu-empty">{error ?? (query ? "No match" : "None")}</div>
        )}
      </FadeScroll>
    </Menu>
  );
}
