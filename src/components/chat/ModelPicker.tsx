import { useMemo, useState } from "react";
import { Check, ChevronDown, Plug, Search } from "lucide-react";
import type { ModelInfo } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { ClaudeIcon } from "../ui/ClaudeIcon";
import { Menu, MenuLabel, useMenuAnchor } from "../ui/Menu";

/** The composer's model button and its dropdown. */
export function ModelPicker() {
  const thread = useActiveThread();
  const models = useAi((s) => s.models);
  const lastModel = useUi((s) => s.lastModel);
  const touchModel = useUi((s) => s.touchModel);
  const openSettings = useUi((s) => s.openSettings);
  const setThreadModel = useWorkspace((s) => s.setThreadModel);
  const menu = useMenuAnchor();

  const current = thread?.model ?? lastModel;
  const label = models.find((m) => m.id === current)?.name ?? current;

  const pick = (id: string) => {
    menu.close();
    touchModel(id);
    if (thread) void setThreadModel(thread.id, id);
  };

  const connect = () => {
    menu.close();
    openSettings("ai");
  };

  return (
    <>
      <button
        type="button"
        className={`composer-model model-trigger${menu.anchor ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        onClick={(e) => (menu.anchor ? menu.close() : menu.openAt(e))}
      >
        <ClaudeIcon size={13} />
        {label}
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={268} onClose={menu.close}>
          <ModelList current={current} onPick={pick} onConnect={connect} />
        </Menu>
      )}
    </>
  );
}

interface Section {
  label: string | null;
  items: ModelInfo[];
}

interface ModelListProps {
  current: string;
  onPick: (id: string) => void;
  onConnect: () => void;
}

function ModelList({ current, onPick, onConnect }: ModelListProps) {
  const models = useAi((s) => s.models);
  const connected = useAi((s) => s.status?.state === "connected");
  const recentModels = useUi((s) => s.recentModels);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<number | null>(null);

  const q = query.trim().toLowerCase();
  const sections = useMemo<Section[]>(() => {
    if (q) return [{ label: null, items: models.filter((m) => m.name.toLowerCase().includes(q)) }];
    const recent = recentModels.flatMap((id) => models.find((m) => m.id === id) ?? []);
    const rest = models.filter((m) => !recent.includes(m));
    return [
      { label: "Recently Used", items: recent },
      { label: "Claude Subscription", items: connected ? rest : [] },
    ].filter((s) => s.items.length > 0);
  }, [q, models, recentModels, connected]);

  const flat = sections.flatMap((s) => s.items);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setCursor((c) => Math.max(0, Math.min(flat.length - 1, (c ?? (step > 0 ? -1 : flat.length)) + step)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = flat[cursor ?? 0];
      if (item) onPick(item.id);
    }
  };

  let index = -1;
  return (
    <>
      <div className="model-scroll" onMouseMove={() => cursor !== null && setCursor(null)}>
        {sections.map((section) => (
          <div key={section.label ?? "results"}>
            {section.label && <MenuLabel>{section.label}</MenuLabel>}
            {section.items.map((m) => {
              index += 1;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="menuitem"
                  className={`menu-item hover-item model-item${index === cursor ? " is-cursor" : ""}`}
                  onClick={() => onPick(m.id)}
                >
                  <span className="menu-item-icon">
                    <ClaudeIcon size={14} />
                  </span>
                  <span className="menu-item-label">{m.name}</span>
                  {m.id === current && <Check size={14} className="text-2" />}
                </button>
              );
            })}
          </div>
        ))}

        {flat.length === 0 && <div className="menu-empty">No models</div>}

        {!q && !connected && (
          <button
            type="button"
            role="menuitem"
            className="menu-item hover-item model-item"
            onClick={onConnect}
          >
            <span className="menu-item-icon">
              <Plug size={14} />
            </span>
            <span className="menu-item-label">Connect Claude Code</span>
          </button>
        )}

        {!q && (
          <>
            <MenuLabel>Local Subscriptions</MenuLabel>
            <button type="button" role="menuitem" className="menu-item model-item" disabled>
              <span className="menu-item-icon">
                <Plug size={14} />
              </span>
              <span className="menu-item-label">Connect ChatGPT</span>
              <span className="menu-item-hint">Soon</span>
            </button>
          </>
        )}
      </div>

      <div className="menu-input model-search">
        <Search size={13} className="text-3" />
        <input
          autoFocus
          value={query}
          placeholder="Search models…"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(null);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
    </>
  );
}
