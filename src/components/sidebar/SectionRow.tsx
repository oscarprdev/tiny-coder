import { useTooltip } from "../ui/Tooltip";

interface SectionRowProps {
  title: string;
  tip: string;
  shortcut?: string;
  selected: boolean;
  onSelect: () => void;
}

/** A section title like the projects' that is also a button, the way to a view. */
export function SectionRow({ title, tip: text, shortcut, selected, onSelect }: SectionRowProps) {
  const tip = useTooltip(text, shortcut);

  return (
    <div
      className={`sidebar-section-title automations-row hover-item${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected ? "page" : undefined}
      onClick={onSelect}
      {...tip.handlers}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onSelect();
      }}
    >
      <span className="automations-row-title">{title}</span>
      {tip.tooltip}
    </div>
  );
}
