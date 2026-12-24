import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, Plug, Search, SlidersHorizontal } from "lucide-react";
import { isEnabled } from "../../lib/models";
import { PROVIDER_IDS, providerOf, PROVIDERS } from "../../lib/providers";
import { reveal } from "../../lib/reveal";
import type { ModelInfo, Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useBotChat, useModelFor, useModels } from "../../store/models";
import { useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Menu, MenuLabel, useMenuAnchor } from "../ui/Menu";

/** The composer's model button and its dropdown. */
export function ModelPicker() {
  const thread = useActiveThread();
  const models = useAi((s) => s.models);
  const touchModel = useUi((s) => s.touchModel);
  const openSettings = useUi((s) => s.openSettings);
  const openQuickSheet = useUi((s) => s.openQuickSheet);
  const setThreadModel = useWorkspace((s) => s.setThreadModel);
  const menu = useMenuAnchor();

  const current = useModelFor(thread);
  const tools = useBotChat(thread);
  const label = models.find((m) => m.id === current)?.name ?? current;

  const pick = (id: string) => {
    menu.close();
    touchModel(id);
    if (thread) void setThreadModel(thread.id, id);
  };

  const connect = () => {
    menu.close();
    openSettings("providers");
  };

  const manage = (provider: Provider) => {
    menu.close();
    openQuickSheet({ kind: "models", provider });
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
        <ProviderIcon provider={providerOf(current)} size={13} />
        {label}
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={268} className="chat-menu" onClose={menu.close}>
          <ModelList tools={tools} current={current} onPick={pick} onManage={manage} onConnect={connect} />
        </Menu>
      )}
    </>
  );
}

/** What the arrow keys move over: a model, a subscription's header, or its Models row. */
type Row = { key: string; model: ModelInfo } | { key: string; provider: Provider } | { key: string; manage: Provider };

/** Rows after this many appear together, so a long list does not trail behind its fold. */
const STAGGER_MAX = 6;

/** `--i` staggers a fold's rows on the way in, `--r` in reverse on the way out. */
const stagger = (i: number, count: number) =>
  ({ "--i": Math.min(i, STAGGER_MAX), "--r": Math.min(count - 1 - i, STAGGER_MAX) }) as CSSProperties;

interface ModelListProps {
  current: string;
  /** Only the providers that can use the app's tools, as a bot's chat needs. */
  tools?: boolean;
  onPick: (id: string) => void;
  /** Opens a provider's models dialog. */
  onManage: (provider: Provider) => void;
  onConnect: () => void;
}

/** The models to pick from, whoever holds the choice. */
export function ModelList({ current, tools = false, onPick, onManage, onConnect }: ModelListProps) {
  const all = useAi((s) => s.models);
  const offered = PROVIDER_IDS.filter((id) => !tools || PROVIDERS[id].mcp);
  const models = tools ? all.filter((m) => offered.includes(m.provider)) : all;
  const providers = useAi((s) => s.providers);
  const isConnected = (id: Provider) => providers[id].status?.state === "connected";
  const overrides = useModels((s) => s.overrides);
  const recentModels = useUi((s) => s.recentModels);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<number | null>(null);
  /** The sections the user opened or closed; the rest keep their initial state. */
  const [toggled, setToggled] = useState<Partial<Record<Provider, boolean>>>({});
  const scroller = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const available = models.filter((m) => isConnected(m.provider) && isEnabled(m, overrides));
  const results = available.filter((m) => m.name.toLowerCase().includes(q));
  const recent = recentModels.flatMap((id) => available.find((m) => m.id === id) ?? []);
  // Also with every model switched off: its Models row is the way back.
  const sections = offered.filter((id) => isConnected(id) && models.some((m) => m.provider === id)).map((id) => ({
    id,
    items: available.filter((m) => m.provider === id),
  }));

  // The section holding the selected model starts open.
  const selected = models.find((m) => m.id === current)?.provider;
  const first = (sections.find((s) => s.id === selected) ?? sections.find((s) => s.items.length > 0) ?? sections[0])?.id;
  const isOpen = (provider: Provider) => toggled[provider] ?? provider === first;
  const toggle = (provider: Provider) => setToggled((t) => ({ ...t, [provider]: !isOpen(provider) }));

  const rows: Row[] = q
    ? results.map((model) => ({ key: model.id, model }))
    : [
        ...recent.map((model) => ({ key: `recent:${model.id}`, model })),
        ...sections.flatMap((s) => [
          { key: s.id, provider: s.id },
          ...(isOpen(s.id)
            ? [...s.items.map((model) => ({ key: `${s.id}:${model.id}`, model })), { key: `manage:${s.id}`, manage: s.id }]
            : []),
        ]),
      ];
  const cursorKey = cursor === null ? null : rows[cursor]?.key;

  useEffect(() => {
    scroller.current?.querySelector(".is-cursor")?.scrollIntoView({ block: "nearest" });
  }, [cursorKey]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setCursor((c) => Math.max(0, Math.min(rows.length - 1, (c ?? (step > 0 ? -1 : rows.length)) + step)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Without a cursor, Enter takes the first model, never a header.
      const row = cursor === null ? rows.find((r) => "model" in r) : rows[cursor];
      if (!row) return;
      if ("model" in row) onPick(row.model.id);
      else if ("manage" in row) onManage(row.manage);
      else toggle(row.provider);
    }
  };

  const item = (m: ModelInfo, key: string, style?: CSSProperties) => (
    <button
      key={m.id}
      type="button"
      role="menuitem"
      className={`menu-item hover-item model-item${m.id === current ? " is-checked" : ""}${key === cursorKey ? " is-cursor" : ""}`}
      style={style}
      onClick={() => onPick(m.id)}
    >
      <span className="menu-item-icon">
        <ProviderIcon provider={m.provider} size={14} />
      </span>
      <span className="menu-item-label">{m.name}</span>
    </button>
  );

  return (
    <>
      <div ref={scroller} className="model-scroll" onMouseMove={() => cursor !== null && setCursor(null)}>
        {q ? (
          <div className="list-section">{results.map((m) => item(m, m.id))}</div>
        ) : (
          <>
            {recent.length > 0 && (
              <div className="list-section">
                <MenuLabel>Recently used</MenuLabel>
                {recent.map((m) => item(m, `recent:${m.id}`))}
              </div>
            )}
            {sections.map((s) => (
              <Subscription
                key={s.id}
                id={s.id}
                label={PROVIDERS[s.id].subscription}
                open={isOpen(s.id)}
                cursor={cursorKey === s.id}
                onToggle={() => toggle(s.id)}
              >
                {s.items.map((m, i) => item(m, `${s.id}:${m.id}`, stagger(i, s.items.length + 1)))}
                <button
                  type="button"
                  role="menuitem"
                  className={`menu-item hover-item model-item model-settings${cursorKey === `manage:${s.id}` ? " is-cursor" : ""}`}
                  style={stagger(s.items.length, s.items.length + 1)}
                  aria-label={`${PROVIDERS[s.id].name} models`}
                  onClick={() => onManage(s.id)}
                >
                  <span className="menu-item-icon">
                    <SlidersHorizontal size={14} />
                  </span>
                  <span className="menu-item-label">Models</span>
                </button>
              </Subscription>
            ))}
          </>
        )}

        {(q ? results.length === 0 : recent.length === 0 && sections.length === 0) && (
          <div className="menu-empty">No models</div>
        )}

        {!q &&
          offered.filter((id) => !isConnected(id)).map((id) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              className="menu-item hover-item model-item"
              onClick={onConnect}
            >
              <span className="menu-item-icon">
                <Plug size={14} />
              </span>
              <span className="menu-item-label">Connect {PROVIDERS[id].name}</span>
            </button>
          ))}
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

interface SubscriptionProps {
  id: Provider;
  label: string;
  open: boolean;
  /** The arrow keys are on the header. */
  cursor: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

/** One subscription's models under a header that folds them. The rows stay mounted, `inert` while closed. */
function Subscription({ id, label, open, cursor, onToggle, children }: SubscriptionProps) {
  const listId = `models-${id}`;
  return (
    <div>
      <button
        type="button"
        role="menuitem"
        className={`menu-item hover-item model-item model-heading${cursor ? " is-cursor" : ""}`}
        aria-expanded={open}
        aria-controls={listId}
        // Focus stays in the search field, which is what takes typing and the arrows.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggle}
      >
        <span className="menu-item-label">{label}</span>
        <ChevronDown size={12} className="model-caret" />
      </button>
      <div
        id={listId}
        className={`collapse model-fold${open ? " is-open" : ""}`}
        inert={!open}
        // Once it has its full height there is something to scroll to.
        onTransitionEnd={(e) => {
          const scroller = e.currentTarget.closest(".model-scroll");
          if (open && scroller && e.target === e.currentTarget) reveal(e.currentTarget.parentElement!, scroller);
        }}
      >
        <div className="collapse-inner">
          <div className="list-section model-fold-list" role="group" aria-label={label}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
