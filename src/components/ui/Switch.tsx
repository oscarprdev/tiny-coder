interface SwitchProps {
  checked: boolean;
  /** What it turns on and off. */
  label: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** An on/off toggle. A button, so Space and Enter flip it. */
export function Switch({ checked, label, disabled, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" aria-hidden />
    </button>
  );
}
