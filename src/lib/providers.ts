// The agents a chat can run on. What sets each one apart is its row here, and the app reads it.
import type { Permission, Provider } from "./types";

interface ProviderInfo {
  name: string;
  /** The model picker's title for its models. */
  subscription: string;
  /** What its page in Settings says first. */
  lead: string;
  /** Words of its own that find that page. */
  keywords: string[];
  /** Installs its CLI, in a terminal. */
  install: string;
  /** Signs in, in a terminal. `null` when the app has a button for it. */
  signInCommand: string | null;
  /** The levels it can be held to. None: it has rules of its own. */
  permissions: readonly Permission[];
  /** It takes the composer's commands that run in the thread, such as `/summarize`. */
  commands: boolean;
  /** Its CLI tells how much of the plan's limits is used. */
  planLimits: boolean;
  /** And how this week's use splits by model. */
  planSplit: boolean;
}

/** In the order the app lists them. */
export const PROVIDERS: Record<Provider, ProviderInfo> = {
  claude: {
    name: "Claude Code",
    subscription: "Claude subscription",
    lead: "Chats run through Claude Code on this Mac, with your own subscription.",
    keywords: ["Anthropic"],
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    signInCommand: "claude auth login",
    permissions: ["readOnly", "edit", "editShell", "full"],
    commands: true,
    planLimits: true,
    planSplit: true,
  },
  openai: {
    name: "OpenAI",
    subscription: "ChatGPT subscription",
    lead: "Chats run through the Codex CLI on this Mac, with your ChatGPT plan or API key. Its commands run in a sandbox, with no network and no commits, unless the thread has Full access.",
    keywords: ["Codex", "ChatGPT", "GPT", "Disconnect"],
    install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    signInCommand: null,
    // It has no list of safe commands: with "Edit + safe shell" it would do the same as with "Edit".
    permissions: ["readOnly", "edit", "full"],
    commands: false,
    planLimits: true,
    planSplit: false,
  },
  grok: {
    name: "Grok",
    subscription: "Grok subscription",
    lead: "Chats run through the Grok CLI on this Mac. Grok can edit files in the thread's folder; shell commands are denied.",
    keywords: ["xAI", "Disconnect"],
    install: "curl -fsSL https://x.ai/cli/install.sh | bash",
    signInCommand: null,
    permissions: [],
    commands: false,
    planLimits: false,
    planSplit: false,
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as Provider[];

/** A record of what `make` gives for each provider. */
export const perProvider = <T>(make: (provider: Provider) => T) =>
  Object.fromEntries(PROVIDER_IDS.map((id) => [id, make(id)])) as Record<Provider, T>;

/**
 * Whose model an id is, by its prefix; Claude's have none. Mirrors `Provider::of_model` in Rust, which
 * refuses to run the model of a provider it doesn't know. Until another is picked it shows as Claude's.
 */
export const providerOf = (model: string): Provider => PROVIDER_IDS.find((id) => model.startsWith(`${id}:`)) ?? "claude";
