import type { ComponentPropsWithRef } from "react";
import { Search } from "lucide-react";

type SearchFieldProps = Omit<ComponentPropsWithRef<"input">, "value" | "onChange"> & {
  value: string;
  /** What it searches, for screen readers. */
  label: string;
  onChange: (value: string) => void;
};

/** The search field of Settings and its dialogs. Clearing it on Esc is its owner's, who knows what Esc does next. */
export function SearchField({ label, onChange, ...input }: SearchFieldProps) {
  return (
    <div className="search-field">
      <Search size={14} />
      <input {...input} aria-label={label} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
