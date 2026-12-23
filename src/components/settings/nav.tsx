import type { ComponentType, ReactNode } from "react";
import { ChartPie, Keyboard, Palette, UserRound } from "lucide-react";
import { perProvider, PROVIDER_IDS, PROVIDERS } from "../../lib/providers";
import { COMMANDS } from "../../lib/shortcuts";
import type { SettingsSection } from "../../store/ui";
import { GithubIcon } from "../ui/GithubIcon";
import { GitLabIcon } from "../ui/GitLabIcon";
import { ProviderIcon } from "../ui/ProviderIcon";
import { AccountSection } from "./AccountSection";
import { AppearanceSection } from "./AppearanceSection";
import { ForgeSection } from "./ForgeSection";
import { ProviderSection } from "./ProviderSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { UsageSection } from "./UsageSection";

interface NavPage {
  label: string;
  icon: ReactNode;
  /** Other words that find the page, such as what it holds. The one that did shows beside its name. */
  keywords: string[];
  page: ComponentType;
}

/** What the pages of GitHub and GitLab both hold. */
const CONNECT_KEYWORDS = ["Token", "CLI", "Browser", "Login", "Sign in", "Reconnect", "Disconnect"];

/**
 * The pages of Settings. A new one is a member of `SettingsSection`, an entry here and its id in `NAV`.
 * An AI provider's needs nothing here: it is made from its row in `PROVIDERS`.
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
  ...perProvider(
    (id): NavPage => ({
      label: PROVIDERS[id].name,
      icon: <ProviderIcon provider={id} size={15} />,
      keywords: ["AI", "Provider", ...PROVIDERS[id].keywords, "CLI", "Models", "Login", "Sign in"],
      page: () => <ProviderSection provider={id} />,
    }),
  ),
  usage: {
    label: "Usage",
    icon: <ChartPie size={15} />,
    keywords: ["Tokens", "Plan limits", "Session", "Week"],
    page: UsageSection,
  },
  github: {
    label: "GitHub",
    icon: <GithubIcon size={15} />,
    keywords: ["Connector", "Pull requests", ...CONNECT_KEYWORDS, "gh"],
    page: () => <ForgeSection key="github" forge="github" />,
  },
  gitlab: {
    label: "GitLab",
    icon: <GitLabIcon size={15} />,
    keywords: ["Connector", "Merge requests", ...CONNECT_KEYWORDS, "glab", "Server", "Host"],
    page: () => <ForgeSection key="gitlab" forge="gitlab" />,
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
  { label: "AI providers", pages: ["usage", ...PROVIDER_IDS] },
  { label: "Connectors", pages: ["github", "gitlab"] },
];

/** What the search goes through, in the order of the nav. */
export const SEARCHABLE = NAV.flatMap(({ pages }) => pages.map((id) => ({ id, ...PAGES[id] })));
