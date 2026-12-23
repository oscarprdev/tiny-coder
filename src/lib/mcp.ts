// The MCP servers the app knows. What sets each one apart is its row here; the addresses are in Rust.

interface KnownServer {
  name: string;
  /** What its card in Settings says while it is not connected. */
  lead: string;
  /** Where its key, or Google's OAuth client, is made. */
  page: { label: string; url: string };
  /** What to do before and after that, a line each. */
  steps: string[];
}

/** One page of Google's makes the client that both of its servers use. */
const GOOGLE = {
  page: {
    label: "Open Google Cloud",
    url: "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true",
  },
  steps: [
    "In Google Cloud, create a Desktop app client. It works only for your account.",
    "Paste its Client ID and Client secret here. Gmail and Calendar share them.",
    "Sign in in your browser and leave every box checked.",
  ],
};

export type KnownServerId = "github" | "linear" | "gmail" | "calendar";

/** In the order the app lists them. */
export const KNOWN_SERVERS: Record<KnownServerId, KnownServer> = {
  github: {
    name: "GitHub",
    lead: "Issues, pull requests and code of your repositories.",
    page: {
      label: "Get a token",
      url: "https://github.com/settings/personal-access-tokens/new?name=Tiny+Coder&description=MCP+for+Tiny+Coder&expires_in=90&contents=write&pull_requests=write&issues=write&actions=read",
    },
    steps: ["Choose the repositories agents can reach.", "Generate the token and paste it here."],
  },
  linear: {
    name: "Linear",
    lead: "Issues, projects and comments of your workspace.",
    page: { label: "Get a key", url: "https://linear.app/settings/account/security" },
    steps: ["Create a personal API key. Its permissions are what agents can do.", "Copy it and paste it here."],
  },
  gmail: { name: "Gmail", lead: "Search, read, label, draft and send your mail.", ...GOOGLE },
  calendar: { name: "Google Calendar", lead: "Read your calendars and manage events.", ...GOOGLE },
};

export const isKnownServer = (id: string): id is KnownServerId => id in KNOWN_SERVERS;

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** `mcp__tiny_linear__list_issues` as "Linear: list issues". Null for a tool of another server. */
export function serverToolTitle(tool: string): string | null {
  const [, id, action] = /^mcp__tiny_([a-z0-9_]+?)__(.+)$/.exec(tool) ?? [];
  if (!id || !action) return null;
  const name = isKnownServer(id) ? KNOWN_SERVERS[id].name : sentence(id.replaceAll("_", " "));
  return `${name}: ${action.replace(/[_-]+/g, " ").trim()}`;
}
