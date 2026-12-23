import type { ComponentType, ReactNode } from "react";
import { Bot, ChartPie, Flag, GitBranch, Keyboard, Palette, Plug, SquareTerminal, UserRound } from "lucide-react";
import { FEATURES } from "../../lib/features";
import { KNOWN_SERVERS } from "../../lib/mcp";
import { PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import { COMMANDS } from "../../lib/shortcuts";
import type { SettingsSection } from "../../store/ui";
import { AccountSection } from "./AccountSection";
import { AppearanceSection } from "./AppearanceSection";
import { CustomActionsSection } from "./CustomActionsSection";
import { FeatureFlagsSection } from "./FeatureFlagsSection";
import { GitSection } from "./GitSection";
import { McpSection } from "./McpSection";
import { ProvidersSection } from "./ProvidersSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { UsageSection } from "./UsageSection";

interface NavPage {
  label: string;
  icon: ReactNode;
  /** Other words that find the page, such as what it holds. The one that did shows beside its name. */
  keywords: string[];
  page: ComponentType;
}

/**
 * The pages of Settings. A new one is a member of `SettingsSection`, an entry here and its id in `NAV`.
 * An AI provider needs nothing here: its card and its search words come from its row in `PROVIDERS`.
 */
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
  customActions: {
    label: "Custom actions",
    icon: <SquareTerminal size={15} />,
    keywords: ["Commands", "Scripts", "Alias", "Shell", "Quick actions"],
    page: CustomActionsSection,
  },
  features: {
    label: "Feature flags",
    icon: <Flag size={15} />,
    keywords: ["Flags", ...FEATURES.map((feature) => feature.label)],
    page: FeatureFlagsSection,
  },
  usage: {
    label: "Usage",
    icon: <ChartPie size={15} />,
    keywords: ["Tokens", "Plan limits", "Session", "Week"],
    page: UsageSection,
  },
  providers: {
    label: "Providers",
    icon: <Bot size={15} />,
    keywords: [
      "AI",
      ...PROVIDER_IDS.flatMap((id) => [PROVIDERS[id].name, ...PROVIDERS[id].keywords]),
      "CLI",
      "Models",
      "Login",
      "Sign in",
      "Reconnect",
      "Disconnect",
    ],
    page: ProvidersSection,
  },
  git: {
    label: "Git",
    icon: <GitBranch size={15} />,
    keywords: [
      "Connector",
      "GitHub",
      "GitLab",
      "Pull requests",
      "Merge requests",
      "Token",
      "CLI",
      "gh",
      "glab",
      "Server",
      "Host",
      "Browser",
      "Login",
      "Sign in",
      "Reconnect",
      "Disconnect",
    ],
    page: GitSection,
  },
  mcp: {
    label: "MCP servers",
    icon: <Plug size={15} />,
    keywords: [
      "Connector",
      "Tools",
      ...Object.values(KNOWN_SERVERS).map((server) => server.name),
      "Mail",
      "Custom server",
      "API key",
      "URL",
      "Reconnect",
      "Disconnect",
    ],
    page: McpSection,
  },
};

interface NavGroup {
  label: string;
  /** Only screen readers get the label: the first group needs no title. */
  untitled?: boolean;
  pages: SettingsSection[];
}

export const NAV: NavGroup[] = [
  { label: "Preferences", untitled: true, pages: ["account", "appearance", "shortcuts", "customActions", "features"] },
  { label: "AI providers", pages: ["usage", "providers"] },
  { label: "Connectors", pages: ["git", "mcp"] },
];

/** What the search goes through, in the order of the nav. */
export const SEARCHABLE = NAV.flatMap(({ pages }) => pages.map((id) => ({ id, ...PAGES[id] })));
