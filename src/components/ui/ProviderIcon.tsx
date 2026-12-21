import type { Provider } from "../../lib/types";
import { ClaudeIcon } from "./ClaudeIcon";
import { GrokIcon } from "./GrokIcon";

/** The brand mark of the agent that runs a model. */
export function ProviderIcon({ provider, size = 14 }: { provider: Provider; size?: number }) {
  return provider === "grok" ? <GrokIcon size={size} /> : <ClaudeIcon size={size} />;
}
