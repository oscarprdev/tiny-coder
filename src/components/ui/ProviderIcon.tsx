import type { ComponentType } from "react";
import type { Provider } from "../../lib/types";
import { ClaudeIcon } from "./ClaudeIcon";
import { GrokIcon } from "./GrokIcon";
import { OpenAiIcon } from "./OpenAiIcon";

const ICONS: Record<Provider, ComponentType<{ size?: number }>> = {
  claude: ClaudeIcon,
  openai: OpenAiIcon,
  grok: GrokIcon,
};

/** The brand mark of the agent that runs a model. */
export function ProviderIcon({ provider, size = 14 }: { provider: Provider; size?: number }) {
  const Icon = ICONS[provider];
  return <Icon size={size} />;
}
