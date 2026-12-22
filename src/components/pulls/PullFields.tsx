import { useCallback, type ReactNode } from "react";
import { ChevronDown, Settings, X } from "lucide-react";
import { gitPullRequestOptions } from "../../lib/commands";
import { useRemote } from "../../lib/useRemote";
import { Avatar, githubAvatar } from "../ui/Avatar";
import { IconButton } from "../ui/IconButton";
import { useMenuAnchor } from "../ui/Menu";
import { labelStyle, OptionPicker, type Option } from "./OptionPicker";

/** The people, labels and branches of the folder's repository. */
export function usePullOptions(rootId: string) {
  const read = useCallback(() => gitPullRequestOptions(rootId), [rootId]);
  return useRemote(read);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** People to pick from, the user first; without those in `except`. */
export function peopleOptions(people: string[] | undefined, me: string | null, except: (string | null)[] = []): Option[] | null {
  if (!people) return null;
  const left = people.filter((p) => !except.some((name) => name !== null && same(name, p)));
  const isMe = (p: string) => me !== null && same(me, p);
  return [
    ...left.filter(isMe).map((name) => ({ name, hint: "You" })),
    ...left.filter((p) => !isMe(p)).map((name) => ({ name })),
  ];
}

interface PullFieldProps {
  /** Plural: "Reviewers". */
  label: string;
  /** Inside the picker's text field. */
  placeholder: string;
  options: Option[] | null;
  error?: string | null;
  /** The names a pick takes off instead of adding. */
  selected: string[];
  allowOther?: boolean;
  /** Only shows the values. */
  readOnly?: boolean;
  disabled?: boolean;
  onToggle: (name: string, on: boolean) => void;
  /** Shows in place of the values when there are none. */
  empty?: ReactNode;
  /** The current values, if any. */
  children: ReactNode[];
}

/** One of a pull request's lists: its values, and a button to change them. */
export function PullField({
  label,
  placeholder,
  options,
  error,
  selected,
  allowOther,
  readOnly,
  disabled,
  onToggle,
  empty = "None",
  children,
}: PullFieldProps) {
  const menu = useMenuAnchor();
  return (
    <section className="pull-field" aria-label={label}>
      <header className="pull-field-head">
        <span>{label}</span>
        {!readOnly && (
          <IconButton label={`Edit ${label.toLowerCase()}`} size="sm" disabled={disabled} onClick={(e) => menu.openAt(e)}>
            <Settings size={13} />
          </IconButton>
        )}
      </header>
      <div className="pull-field-values fade-list">{children.length > 0 ? children : <span className="text-3">{empty}</span>}</div>
      {menu.anchor && (
        <OptionPicker
          anchor={menu.anchor}
          placeholder={placeholder}
          options={options}
          error={error}
          selected={selected}
          allowOther={allowOther}
          onPick={(name) => onToggle(name, !selected.includes(name))}
          onClose={menu.close}
        />
      )}
    </section>
  );
}

interface ValueProps {
  name: string;
  onRemove?: () => void;
}

/** A reviewer or an assignee; `children` says more about them. A team has no picture. */
export function Person({ name, team, onRemove, children }: ValueProps & { team?: boolean; children?: ReactNode }) {
  return (
    <div className="person">
      <Avatar name={name} url={team ? null : githubAvatar(name)} />
      <span className="truncate" title={name}>
        {name}
      </span>
      {children}
      {onRemove && (
        <IconButton label={`Remove ${name}`} size="sm" className="person-remove" onClick={onRemove}>
          <X size={12} />
        </IconButton>
      )}
    </div>
  );
}

export function LabelChip({ name, color, onRemove }: ValueProps & { color: string }) {
  return (
    <span className={`label-chip${onRemove ? " is-removable" : ""}`} style={labelStyle(color)} title={name}>
      <span className="truncate">{name}</span>
      {onRemove && (
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove}>
          <X size={11} />
        </button>
      )}
    </span>
  );
}

interface BasePickerProps {
  value: string;
  /** Null while they are read. */
  branches: string[] | null;
  error?: string | null;
  disabled?: boolean;
  onPick: (branch: string) => void;
}

/** The branch a pull request merges into. */
export function BasePicker({ value, branches, error, disabled, onPick }: BasePickerProps) {
  const menu = useMenuAnchor();
  return (
    <>
      <button type="button" className="branch-btn" title="Base branch" disabled={disabled} onClick={(e) => menu.openAt(e)}>
        <span className="truncate">{value}</span>
        <ChevronDown size={13} className="text-3" />
      </button>
      {menu.anchor && (
        <OptionPicker
          anchor={menu.anchor}
          placeholder="Find branch"
          options={branches && branches.map((name) => ({ name }))}
          error={error}
          selected={[value]}
          allowOther
          onPick={(branch) => {
            menu.close();
            onPick(branch);
          }}
          onClose={menu.close}
        />
      )}
    </>
  );
}
