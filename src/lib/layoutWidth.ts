/** The side panel is never narrower, on any tab. app.css has it as `--panel-min-w`. */
export const PANEL_MIN = 430;
export const PANEL_MAX = 1100;
export const PANEL_DEFAULT = 560;

/** What the Automations view keeps between the sidebar and its panel. */
export const WORKSPACE_MIN = 480;

/** Used while there is no composer to measure. Keep in step with `minWidth` in tauri.conf.json. */
const FALLBACK_WINDOW_MIN = 960;

/** A width within the panel's bounds, whatever was dragged or stored. */
export function clampPanelWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width)) return PANEL_DEFAULT;
  return Math.min(PANEL_MAX, Math.max(PANEL_MIN, width));
}

interface WindowLayout {
  /** The sidebar with its inset, 0 while hidden. */
  sidebar: number;
  /** The overview column, 0 while hidden. */
  overview: number;
  /** The stacked composer as measured, null while there is none. */
  composer: number | null;
  panelShown: boolean;
  /** The screen's usable width: macOS grows a window to its minimum, even past the screen. */
  screen: number;
}

/** The narrowest the window can be with everything that is open still in full. */
export function windowMinWidth({ sidebar, overview, composer, panelShown, screen }: WindowLayout): number {
  const width =
    composer === null ? FALLBACK_WINDOW_MIN : Math.ceil(sidebar + overview + composer + (panelShown ? PANEL_MIN : 0));
  return Math.min(width, screen);
}
