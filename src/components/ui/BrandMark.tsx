import type { ComponentType } from "react";
import type { KnownServerId } from "../../lib/mcp";
import type { Forge, Provider } from "../../lib/types";
import { GithubIcon } from "./GithubIcon";
import { GitLabIcon } from "./GitLabIcon";
import { GmailIcon } from "./GmailIcon";
import { GoogleCalendarIcon } from "./GoogleCalendarIcon";
import { LinearIcon } from "./LinearIcon";
import { PROVIDER_ICONS } from "./ProviderIcon";

/** Whatever the app connects to. */
export type Brand = Provider | Forge | KnownServerId;

export const BRAND_ICONS: Record<Brand, ComponentType<{ size?: number }>> = {
  ...PROVIDER_ICONS,
  github: GithubIcon,
  gitlab: GitLabIcon,
  linear: LinearIcon,
  gmail: GmailIcon,
  calendar: GoogleCalendarIcon,
};

/** A brand's icon in its box. The same box for every brand: a new one only needs its icon above. */
export function BrandMark({ brand }: { brand: Brand }) {
  const Icon = BRAND_ICONS[brand];
  return (
    <span className="brand-mark gem-border">
      <Icon size={20} />
    </span>
  );
}
