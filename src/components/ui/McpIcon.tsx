import { Plug } from "lucide-react";
import { isKnownServer } from "../../lib/mcp";
import { BRAND_ICONS } from "./BrandMark";

/** An MCP server's mark, a plug for one of the user's own. */
export function McpIcon({ id, size = 14 }: { id: string; size?: number }) {
  const Icon = isKnownServer(id) ? BRAND_ICONS[id] : Plug;
  return <Icon size={size} />;
}
