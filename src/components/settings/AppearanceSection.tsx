import { Moon, Sun } from "lucide-react";
import { type Theme, useTheme } from "../../store/theme";

const OPTIONS: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "dark", label: "Dark", icon: Moon },
  { id: "light", label: "Light", icon: Sun },
];

export function AppearanceSection() {
  const theme = useTheme((s) => s.theme);
  const setTheme = useTheme((s) => s.setTheme);

  return (
    <section className="settings-section">
      <h2>Appearance</h2>
      <p className="settings-lead">Pick how Tiny Coder looks on this Mac.</p>

      <div className="theme-options" role="radiogroup" aria-label="Theme">
        {OPTIONS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={theme === id}
            className={`theme-option${theme === id ? " is-active" : ""}`}
            onClick={() => setTheme(id)}
          >
            <span className={`theme-preview is-${id}`} aria-hidden>
              <span className="theme-preview-sidebar" />
              <span className="theme-preview-chat">
                <span className="theme-preview-line" />
                <span className="theme-preview-line is-short" />
              </span>
            </span>
            <span className="theme-option-label">
              <Icon size={14} />
              {label}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
