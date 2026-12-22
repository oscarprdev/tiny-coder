import type { ComponentType, ReactNode } from "react";
import { ChartPie, Keyboard, Palette, UserRound } from "lucide-react";
import { COMMANDS } from "../../lib/shortcuts";
import type { SettingsSection } from "../../store/ui";
import { ClaudeIcon } from "../ui/ClaudeIcon";
import { GithubIcon } from "../ui/GithubIcon";
import { GrokIcon } from "../ui/GrokIcon";
import { AccountSection } from "./AccountSection";
import { AppearanceSection } from "./AppearanceSection";
import { ClaudeSection } from "./ClaudeSection";
import { GithubSection } from "./GithubSection";
import { GrokSection } from "./GrokSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { UsageSection } from "./UsageSection";

interface NavPage {
  label: string;
  icon: ReactNode;
  /** Other words that find the page, such as what it holds. The one that did shows beside its name. */
  keywords: string[];
  page: ComponentType;
}

/** The pages of Settings. A new one is a member of `SettingsSection`, an entry here and its id in `NAV`. */
export const PAGES: Record<SettingsSection, NavPage> = {
  account: {
    label: "Account",
    icon: <UserRound size={15} />,
    keywords: ["Profile", "Name", "Email"],
    page: AccountSection,
  },
  appearance: {
    label: "Appearance",
    icon: <Palette size={15} />,
    keywords: ["Themes", "Dark", "Light", "Mode", "Colors", "Fonts", "Interface", "Code", "Terminal"],
    page: AppearanceSection,
  },
  shortcuts: {
    label: "Shortcuts",
    icon: <Keyboard size={15} />,
    keywords: ["Keyboard", "Hotkeys", "Reset", ...COMMANDS.map((command) => command.label)],
    page: ShortcutsSection,
  },
  claude: {
    label: "Claude Code",
    icon: <ClaudeIcon size={15} />,
    keywords: ["AI", "Provider", "Anthropic", "CLI", "Models", "Login", "Sign in"],
    page: ClaudeSection,
  },
  grok: {
    label: "Grok",
    icon: <GrokIcon size={15} />,
    keywords: ["AI", "Provider", "xAI", "CLI", "Models", "Login", "Sign in", "Disconnect"],
    page: GrokSection,
  },
  usage: {
    label: "Usage",
    icon: <ChartPie size={15} />,
    keywords: ["Tokens", "Plan limits", "Session", "Week"],
    page: UsageSection,
  },
  github: {
    label: "GitHub",
    icon: <GithubIcon size={15} />,
    keywords: ["Connector", "Pull requests", "CLI", "Login", "Sign in", "Disconnect"],
    page: GithubSection,
  },
};

interface NavGroup {
  label: string;
  /** Only screen readers get the label: the first group needs no title. */
  untitled?: boolean;
  pages: SettingsSection[];
}

export const NAV: NavGroup[] = [
  { label: "Preferences", untitled: true, pages: ["account", "appearance", "shortcuts"] },
  { label: "AI providers", pages: ["claude", "grok", "usage"] },
  { label: "Connectors", pages: ["github"] },
];

/** What the search goes through, in the order of the nav. */
export const SEARCHABLE = NAV.flatMap(({ pages }) => pages.map((id) => ({ id, ...PAGES[id] })));
