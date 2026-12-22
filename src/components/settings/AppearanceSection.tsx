import { useId, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { type Palette, PALETTES, type Theme, useTheme } from "../../store/theme";
import { FontSettings } from "./FontSettings";
import { SettingsPage, SettingsPanel } from "./parts";

const MODES: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "dark", label: "Dark", icon: Moon },
  { id: "light", label: "Light", icon: Sun },
];

export function AppearanceSection() {
  const theme = useTheme((s) => s.theme);
  const palette = useTheme((s) => s.palette);
  const setTheme = useTheme((s) => s.setTheme);
  const setPalette = useTheme((s) => s.setPalette);
  const group = useId();

  return (
    <SettingsPage title="Appearance" lead="Pick how Tiny Coder looks on this Mac.">
      <SettingsPanel title="Themes">
        <div className="theme-options" role="radiogroup" aria-label="Mode">
          {MODES.map(({ id, label, icon: Icon }) => (
            <ThemeOption key={id} group={`${group}mode`} theme={id} palette={palette} checked={theme === id} onPick={() => setTheme(id)}>
              <Icon size={14} />
              {label}
            </ThemeOption>
          ))}
        </div>

        <div className="theme-options is-palettes" role="radiogroup" aria-label="Theme">
          {PALETTES.map(({ id, label }) => (
            <ThemeOption key={id} group={`${group}theme`} theme={theme} palette={id} checked={palette === id} onPick={() => setPalette(id)}>
              {label}
            </ThemeOption>
          ))}
        </div>
      </SettingsPanel>

      <SettingsPanel title="Fonts">
        <FontSettings />
      </SettingsPanel>
    </SettingsPage>
  );
}

interface ThemeOptionProps {
  /** The name its radio shares with the others it is picked from. */
  group: string;
  theme: Theme;
  palette: Palette;
  checked: boolean;
  onPick: () => void;
  children: ReactNode;
}

/** A radio with the look it gives above its name. */
function ThemeOption({ group, theme, palette, checked, onPick, children }: ThemeOptionProps) {
  return (
    <label className={`theme-option${checked ? " is-active" : ""}`}>
      <input type="radio" className="unseen-radio" name={group} checked={checked} onChange={onPick} />
      <Preview theme={theme} palette={palette} />
      <span className="theme-option-label">{children}</span>
    </label>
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
