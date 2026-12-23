import { memo, useCallback, useEffect, useRef } from "react";
import { Channel } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { SquareTerminal, X } from "lucide-react";
import * as api from "../../lib/commands";
import { openMeasurable, terminalFont } from "../../lib/terminalFont";
import { useFonts } from "../../store/fonts";
import { scheduleGitRefresh } from "../../store/git";
import { reportError } from "../../store/toasts";
import { type Palette, type Theme, useTheme } from "../../store/theme";
import { useUi, type TerminalTab } from "../../store/ui";
import { useActiveRoot } from "../../store/workspace";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";

export const TerminalView = memo(function TerminalView({ visible }: { visible: boolean }) {
  const project = useActiveRoot();
  const terminals = useUi((s) => s.terminals);
  const activeKey = useUi((s) => (project ? s.activeTerminal[project.id] : undefined));
  const ensureTerminal = useUi((s) => s.ensureTerminal);
  const closeTerminal = useUi((s) => s.closeTerminal);
  const selectTerminal = useUi((s) => s.selectTerminal);

  const mine = project ? terminals.filter((t) => t.projectId === project.id) : [];
  const active = mine.find((t) => t.key === activeKey) ?? mine[mine.length - 1];

  // Showing the tab reuses the project's shell and only opens one when it has none.
  useEffect(() => {
    if (visible && project) ensureTerminal(project.id);
  }, [visible, project, mine.length, ensureTerminal]);

  return (
    <div className="terminals">
      {mine.length > 1 && (
        <HoverList className="terminal-tabs" role="tablist">
          {mine.map((t) => (
            <div
              key={t.key}
              role="tab"
              aria-selected={t.key === active?.key}
              className={`terminal-tab hover-item${t.key === active?.key ? " is-active" : ""}`}
              onClick={() => project && selectTerminal(project.id, t.key)}
            >
              <SquareTerminal size={13} />
              <span>{t.title}</span>
              <IconButton
                label="Close"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTerminal(t.key);
                }}
              >
                <X size={12} />
              </IconButton>
            </div>
          ))}
        </HoverList>
      )}
      <div className="terminal-stack">
        {terminals.map((t) => (
          <TerminalInstance key={t.key} tab={t} visible={visible && t.key === active?.key} />
        ))}
      </div>
    </div>
  );
});

/** A shell is refitted at most this often while its size changes: each time reflows its whole history. */
const FIT_MS = 50;

const DARK = {
  background: "#181818",
  foreground: "#e4e4e4",
  cursor: "#e4e4e4",
  cursorAccent: "#181818",
  selectionBackground: "#3a3d41",
  black: "#1e1e1e",
  red: "#f85149",
  green: "#3fb950",
  yellow: "#d29922",
  blue: "#58a6ff",
  magenta: "#bc8cff",
  cyan: "#39c5cf",
  white: "#d0d0d0",
  brightBlack: "#6e7681",
  brightRed: "#ff7b72",
  brightGreen: "#56d364",
  brightYellow: "#e3b341",
  brightBlue: "#79c0ff",
  brightMagenta: "#d2a8ff",
  brightCyan: "#56d4dd",
  brightWhite: "#ffffff",
};

const LIGHT = {
  background: "#ffffff",
  foreground: "#222222",
  cursor: "#222222",
  cursorAccent: "#ffffff",
  selectionBackground: "#cfe3fb",
  black: "#222222",
  red: "#cf222e",
  green: "#316951",
  yellow: "#9a6700",
  blue: "#0969da",
  magenta: "#8250df",
  cyan: "#1b7c83",
  white: "#6e7781",
  brightBlack: "#57606a",
  brightRed: "#a40e26",
  brightGreen: "#1a7f37",
  brightYellow: "#7d4e00",
  brightBlue: "#218bff",
  brightMagenta: "#a475f9",
  brightCyan: "#3192aa",
  brightWhite: "#8c959f",
};

const TERMINAL_THEMES: Record<Theme, typeof DARK> = { dark: DARK, light: LIGHT };

/** The default theme has its own shell colours; the others take them from their CSS tokens. */
function terminalTheme(theme: Theme, palette: Palette): typeof DARK {
  if (palette === "default") return TERMINAL_THEMES[theme];
  const css = getComputedStyle(document.documentElement);
  // Only tokens that are plain hex values, not the mixed ones: xterm has to parse them.
  const token = (name: string) => css.getPropertyValue(`--${name}`).trim();
  const [bg, text, muted, faint] = [token("bg"), token("text"), token("text-2"), token("text-3")];
  const [red, green, yellow] = [token("red"), token("green"), token("amber")];
  const [blue, magenta, cyan] = [token("blue"), token("magenta"), token("cyan")];
  return {
    background: bg,
    foreground: text,
    cursor: text,
    cursorAccent: bg,
    selectionBackground: token("border"),
    black: theme === "dark" ? token("bg-raised") : text,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white: muted,
    brightBlack: faint,
    brightRed: red,
    brightGreen: green,
    brightYellow: yellow,
    brightBlue: blue,
    brightMagenta: magenta,
    brightCyan: cyan,
    brightWhite: theme === "dark" ? text : faint,
  };
}

/** One xterm bound to one shell. Mounted for the tab's whole life, hidden when inactive. */
function TerminalInstance({ tab, visible }: { tab: TerminalTab; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const theme = useTheme((s) => s.theme);
  const palette = useTheme((s) => s.palette);
  const fonts = useFonts((s) => s.overrides);

  // An open shell follows the theme live.
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = terminalTheme(theme, palette);
  }, [theme, palette]);

  // And the font. A hidden host measures glyphs as 0 wide, so its font waits until it shows.
  const syncFont = useCallback(() => {
    const term = termRef.current;
    const shown = () => termRef.current === term && (hostRef.current?.offsetWidth ?? 0) > 0;
    if (!term || !shown()) return;
    const family = terminalFont();
    if (term.options.fontFamily === family) return;
    term.options.fontFamily = family;
    fitRef.current?.fit();
    // Cells measured before the font was ready are measured again: xterm only does on a change.
    void document.fonts.load(`12px ${family}`).then(() => {
      if (!shown() || term.options.fontFamily !== family) return;
      term.options.fontFamily = "monospace";
      term.options.fontFamily = family;
      fitRef.current?.fit();
    });
  }, []);
  useEffect(syncFont, [fonts, syncFont]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const applied = useTheme.getState();
    let disposed = false;
    // This run's shell. Local, so a shell that was closed by an earlier run (StrictMode
    // mounts twice) cannot clear the id of the live one when its exit arrives late.
    let shellId: number | null = null;

    const term = new Terminal({
      fontFamily: terminalFont(),
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: terminalTheme(applied.theme, applied.palette),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const removeMeasure = openMeasurable(term, host);
    termRef.current = term;
    fitRef.current = fit;
    if (host.offsetWidth > 0) fit.fit();

    const output = new Channel<api.TerminalMessage>();
    output.onmessage = (msg) => {
      if (msg instanceof ArrayBuffer) term.write(new Uint8Array(msg));
      else if (Array.isArray(msg)) term.write(Uint8Array.from(msg));
      else if (msg && typeof msg === "object" && "exit" in msg) {
        if (disposed) return;
        term.write("\r\n\x1b[2m[Process exited]\x1b[0m\r\n");
        shellId = null;
      }
    };

    const input = term.onData((data) => {
      if (shellId === null) return;
      api.terminalWrite(shellId, data).catch(() => {});
      // A command may have changed files; refresh the diff once things settle.
      if (data.includes("\r")) scheduleGitRefresh(tab.projectId, 1500);
    });

    api
      .terminalOpen(tab.projectId, term.cols, term.rows, tab.input, output)
      .then((id) => {
        if (disposed) return void api.terminalClose(id);
        shellId = id;
        // It may have been resized while the shell was starting.
        api.terminalResize(id, term.cols, term.rows).catch(() => {});
      })
      .catch((e) => {
        term.write(`\x1b[31mCouldn't start a shell.\x1b[0m\r\n`);
        reportError(e);
      });

    let fitTimer = 0;
    const observer = new ResizeObserver(() => {
      if (fitTimer) return;
      fitTimer = window.setTimeout(() => {
        fitTimer = 0;
        if (host.offsetWidth === 0 || host.offsetHeight === 0) return;
        syncFont();
        fit.fit();
      }, FIT_MS);
    });
    // Only a change of columns or rows concerns the shell.
    const resized = term.onResize(({ cols, rows }) => {
      if (shellId !== null) api.terminalResize(shellId, cols, rows).catch(() => {});
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      window.clearTimeout(fitTimer);
      resized.dispose();
      input.dispose();
      if (shellId !== null) void api.terminalClose(shellId);
      shellId = null;
      term.dispose();
      removeMeasure();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [tab.projectId, tab.input, syncFont]);

  useEffect(() => {
    if (!visible) return;
    const raf = requestAnimationFrame(() => {
      syncFont();
      fitRef.current?.fit();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [visible, syncFont]);

  return <div ref={hostRef} className="terminal-host" style={{ display: visible ? undefined : "none" }} />;
}
