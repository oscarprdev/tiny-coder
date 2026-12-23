// The agents a chat can run on. What sets each one apart is its row here, and the app reads it.
import type { Permission, Provider } from "./types";

interface ProviderInfo {
  name: string;
  /** The model picker's title for its models. */
  subscription: string;
  /** What its card in Settings says while it is not connected. */
  lead: string;
  /** Words of its own that find the Providers page. */
  keywords: string[];
  /** Installs its CLI, in a terminal. */
  install: string;
  /** Signs in, in a terminal. `null` when the app has a button for it. */
  signInCommand: string | null;
  /** The levels it can be held to. None: it has rules of its own. */
  permissions: readonly Permission[];
  /** The lowest of them at which it can run git to read the history. */
  gitFrom: Permission;
  /** It takes the composer's commands that run in the thread, such as `/summarize`. */
  commands: boolean;
  /** Its CLI can use the MCP servers connected in Settings. Mirrors `supported` in `services/mcp.rs`. */
  mcp: boolean;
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
    lead: "Chats run through Claude Code on this Mac.",
    keywords: ["Anthropic"],
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    signInCommand: "claude auth login",
    permissions: ["readOnly", "edit", "editShell", "full"],
    gitFrom: "editShell",
    commands: true,
    mcp: true,
    planLimits: true,
    planSplit: true,
  },
  openai: {
    name: "OpenAI",
    subscription: "ChatGPT subscription",
    lead: "Chats run through Codex on this Mac.",
    keywords: ["Codex", "ChatGPT", "GPT"],
    install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    signInCommand: null,
    // It has no list of safe commands: with "Edit + safe shell" it would do the same as with "Edit".
    permissions: ["readOnly", "edit", "full"],
    // Its commands always run, in a sandbox.
    gitFrom: "readOnly",
    commands: false,
    mcp: true,
    planLimits: true,
    planSplit: false,
  },
  cursor: {
    name: "Cursor",
    subscription: "Cursor subscription",
    lead: "Chats run through the Cursor CLI on this Mac, with your Cursor plan.",
    keywords: ["Composer"],
    install: "curl https://cursor.com/install -fsS | bash",
    signInCommand: null,
    // Below Full access it runs no command.
    permissions: ["readOnly", "edit", "full"],
    gitFrom: "full",
    commands: false,
    mcp: false,
    planLimits: false,
    planSplit: false,
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as Provider[];

/** A record of what `make` gives for each provider. */
export const perProvider = <T>(make: (provider: Provider) => T) =>
  Object.fromEntries(PROVIDER_IDS.map((id) => [id, make(id)])) as Record<Provider, T>;

/**
 * Whose model an id is, by its prefix; Claude's have none. One of a provider the app doesn't have
 * reads as Claude's: ask `hasProvider` first where that matters.
 */
export const providerOf = (model: string): Provider => PROVIDER_IDS.find((id) => model.startsWith(`${id}:`)) ?? "claude";

/**
 * Whether an id is a model of a provider the app has. One since removed leaves its ids saved, in
 * threads and in the preferences, and Rust refuses to run them. Mirrors `Provider::of_model`.
 */
export const hasProvider = (model: string) => {
  const prefix = /^([a-z]*):/.exec(model)?.[1];
  return prefix === undefined || PROVIDER_IDS.some((id) => id === prefix);
};

/**
 * Whose mark goes by a saved model, `null` for a provider the app doesn't have. Dividers saved
 * before they kept the id have only the name, and Grok's one model was called that.
 */
export const markOf = (model: string): Provider | null =>
  model === "Grok" || !hasProvider(model) ? null : providerOf(model);
