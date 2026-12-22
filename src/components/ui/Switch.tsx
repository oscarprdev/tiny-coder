interface SwitchProps {
  checked: boolean;
  /** What it turns on and off. */
  label: string;
  /** The id of the text that says more about it. */
  describedBy?: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** An on/off toggle. A button, so Space and Enter flip it. */
export function Switch({ checked, label, describedBy, disabled, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" aria-hidden />
    </button>
  );
}
