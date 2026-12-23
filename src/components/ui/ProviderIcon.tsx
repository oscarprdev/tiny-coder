import type { ComponentType } from "react";
import type { Provider } from "../../lib/types";
import { ClaudeIcon } from "./ClaudeIcon";
import { CursorIcon } from "./CursorIcon";
import { OpenAiIcon } from "./OpenAiIcon";

export const PROVIDER_ICONS: Record<Provider, ComponentType<{ size?: number }>> = {
  claude: ClaudeIcon,
  openai: OpenAiIcon,
  cursor: CursorIcon,
};

/** The brand mark of the agent that runs a model. */
export function ProviderIcon({ provider, size = 14 }: { provider: Provider; size?: number }) {
  const Icon = PROVIDER_ICONS[provider];
  return <Icon size={size} />;
}
