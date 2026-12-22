import { Moon, Sun } from "lucide-react";
import { type Palette, PALETTES, type Theme, useTheme } from "../../store/theme";
import { FontSettings } from "./FontSettings";

const MODES: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "dark", label: "Dark", icon: Moon },
  { id: "light", label: "Light", icon: Sun },
];

export function AppearanceSection() {
  const theme = useTheme((s) => s.theme);
  const palette = useTheme((s) => s.palette);
  const setTheme = useTheme((s) => s.setTheme);
  const setPalette = useTheme((s) => s.setPalette);

  return (
    <section className="settings-section">
      <h2>Appearance</h2>
      <p className="settings-lead">Pick how Tiny Coder looks on this Mac.</p>

      <div className="settings-panel">
        <h3>Themes</h3>
        <div className="theme-options" role="radiogroup" aria-label="Mode">
          {MODES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={theme === id}
              className={`theme-option${theme === id ? " is-active" : ""}`}
              onClick={() => setTheme(id)}
            >
              <Preview theme={id} palette={palette} />
              <span className="theme-option-label">
                <Icon size={14} />
                {label}
              </span>
            </button>
          ))}
        </div>

        <div className="theme-options is-palettes" role="radiogroup" aria-label="Theme">
          {PALETTES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={palette === id}
              className={`theme-option${palette === id ? " is-active" : ""}`}
              onClick={() => setPalette(id)}
            >
              <Preview theme={theme} palette={id} />
              <span className="theme-option-label">{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="settings-panel">
        <h3>Fonts</h3>
        <FontSettings />
      </div>
    </section>
  );
}

/** A small window in the colours of a theme: its attributes give it that theme's tokens. */
function Preview({ theme, palette }: { theme: Theme; palette: Palette }) {
  return (
    <span className="theme-preview" data-theme={theme} data-palette={palette} aria-hidden>
      <span className="theme-preview-sidebar" />
      <span className="theme-preview-chat">
        <span className="theme-preview-line" />
        <span className="theme-preview-line is-short" />
        <span className="theme-preview-code">
          <i />
          <i />
          <i />
        </span>
      </span>
    </span>
  );
}
