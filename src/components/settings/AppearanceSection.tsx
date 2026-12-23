import { useId, type ReactNode } from "react";
import { type Palette, PALETTES, type Theme, useTheme } from "../../store/theme";
import { Segmented } from "../ui/Segmented";
import { FontSettings } from "./FontSettings";
import { SettingList, SettingRow, SettingsPage, SettingsPanel } from "./parts";

const MODES: { id: Theme; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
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
        <SettingList>
          <SettingRow label="Mode">
            {() => <Segmented label="Mode" options={MODES} value={theme} onChange={setTheme} />}
          </SettingRow>
        </SettingList>

        <div className="theme-options" role="radiogroup" aria-label="Theme">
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
