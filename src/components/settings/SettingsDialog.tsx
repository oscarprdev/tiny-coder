import { Fragment, useEffect, type ReactNode } from "react";
import { ChartPie, GitBranch, Keyboard, Palette, UserRound, X } from "lucide-react";
import { type SettingsSection, useUi } from "../../store/ui";
import { ClaudeIcon } from "../ui/ClaudeIcon";
import { GrokIcon } from "../ui/GrokIcon";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { AccountSection } from "./AccountSection";
import { AppearanceSection } from "./AppearanceSection";
import { ClaudeSection } from "./ClaudeSection";
import { GithubSection } from "./GithubSection";
import { GrokSection } from "./GrokSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { UsageSection } from "./UsageSection";

interface NavItem {
  id: SettingsSection;
  label: string;
  icon: ReactNode;
}

interface NavGroup {
  /** A heading above the items: level 1 is a group, level 2 a sub-group. */
  heading?: { label: string; level: 1 | 2 };
  items: NavItem[];
}

const NAV: NavGroup[] = [
  {
    items: [
      { id: "account", label: "Account", icon: <UserRound size={15} /> },
      { id: "appearance", label: "Appearance", icon: <Palette size={15} /> },
      { id: "shortcuts", label: "Shortcuts", icon: <Keyboard size={15} /> },
    ],
  },
  { heading: { label: "Integrations", level: 1 }, items: [] },
  {
    heading: { label: "Git connector", level: 2 },
    items: [{ id: "github", label: "GitHub", icon: <GitBranch size={15} /> }],
  },
  {
    heading: { label: "AI providers", level: 2 },
    items: [
      { id: "usage", label: "Usage", icon: <ChartPie size={15} /> },
      { id: "claude", label: "Claude Code", icon: <ClaudeIcon size={15} /> },
      { id: "grok", label: "Grok", icon: <GrokIcon size={15} /> },
    ],
  },
];

/** ⌘,: profile, preferences and integrations. */
export function SettingsDialog() {
  const section = useUi((s) => s.settings);
  if (!section) return null;
  return <Dialog section={section} />;
}

function Dialog({ section }: { section: SettingsSection }) {
  const close = useUi((s) => s.closeSettings);
  const select = useUi((s) => s.setSettingsSection);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <div className="settings-overlay" onMouseDown={close}>
      <div className="settings" role="dialog" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-title">Settings</div>
          <HoverList className="settings-menu">
            {NAV.map((group, i) => (
              <Fragment key={group.heading?.label ?? i}>
                {group.heading && (
                  <div className={`settings-nav-heading is-level-${group.heading.level}`}>{group.heading.label}</div>
                )}
                {group.items.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`settings-nav-item hover-item${section === s.id ? " is-active" : ""}`}
                    aria-current={section === s.id ? "page" : undefined}
                    onClick={() => select(s.id)}
                  >
                    {s.icon}
                    {s.label}
                  </button>
                ))}
              </Fragment>
            ))}
          </HoverList>
        </nav>
        <div className="settings-main">
          <div className="settings-close">
            <IconButton label="Close settings" shortcut="Esc" onClick={close}>
              <X size={16} />
            </IconButton>
          </div>
          {/* The nav stays put; only the page scrolls. */}
          <div className="settings-body">
            {section === "account" && <AccountSection />}
            {section === "appearance" && <AppearanceSection />}
            {section === "shortcuts" && <ShortcutsSection />}
            {section === "github" && <GithubSection />}
            {section === "usage" && <UsageSection />}
            {section === "claude" && <ClaudeSection />}
            {section === "grok" && <GrokSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
