import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, Plug, Search } from "lucide-react";
import { isEnabled } from "../../lib/models";
import type { ModelInfo, Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useModelFor, useModels } from "../../store/models";
import { type SettingsSection, useUi } from "../../store/ui";
import { useActiveThread, useWorkspace } from "../../store/workspace";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Menu, MenuLabel, useMenuAnchor } from "../ui/Menu";

/** The composer's model button and its dropdown. */
export function ModelPicker() {
  const thread = useActiveThread();
  const models = useAi((s) => s.models);
  const touchModel = useUi((s) => s.touchModel);
  const openSettings = useUi((s) => s.openSettings);
  const setThreadModel = useWorkspace((s) => s.setThreadModel);
  const menu = useMenuAnchor();

  const current = useModelFor(thread);
  const currentModel = models.find((m) => m.id === current);
  const label = currentModel?.name ?? current;

  const pick = (id: string) => {
    menu.close();
    touchModel(id);
    if (thread) void setThreadModel(thread.id, id);
  };

  const connect = (section: SettingsSection) => {
    menu.close();
    openSettings(section);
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
        <ProviderIcon provider={currentModel?.provider ?? "claude"} size={13} />
        {label}
        <ChevronDown size={12} className="text-3" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} align="end" width={268} className="chat-menu" onClose={menu.close}>
          <ModelList current={current} onPick={pick} onConnect={connect} />
        </Menu>
      )}
    </>
  );
}

/** The agents the picker offers, with where to sign in to each. */
const PROVIDERS: { id: Provider; label: string; connect: string; section: SettingsSection }[] = [
  { id: "claude", label: "Claude subscription", connect: "Connect Claude Code", section: "claude" },
  { id: "grok", label: "Grok subscription", connect: "Connect Grok", section: "grok" },
];

/** What the arrow keys move over: a model, or a subscription's header. */
type Row = { key: string; model: ModelInfo } | { key: string; provider: Provider };

/** Rows after this many appear together, so a long list does not trail behind its fold. */
const STAGGER_MAX = 6;

/** Scrolls the list so a section that just opened is in view, without pushing its header out. */
function reveal(section: HTMLElement) {
  const scroller = section.closest(".model-scroll");
  if (!scroller) return;
  const box = section.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const hidden = box.bottom - view.bottom;
  if (hidden > 0) scroller.scrollBy({ top: Math.min(hidden, box.top - view.top) });
}

interface ModelListProps {
  current: string;
  onPick: (id: string) => void;
  onConnect: (section: SettingsSection) => void;
}

function ModelList({ current, onPick, onConnect }: ModelListProps) {
  const models = useAi((s) => s.models);
  const claudeConnected = useAi((s) => s.status?.state === "connected");
  const grokConnected = useAi((s) => s.grokStatus?.state === "connected");
  const connected: Record<Provider, boolean> = { claude: claudeConnected, grok: grokConnected };
  const overrides = useModels((s) => s.overrides);
  const recentModels = useUi((s) => s.recentModels);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<number | null>(null);
  /** The sections the user opened or closed; the rest keep their initial state. */
  const [toggled, setToggled] = useState<Partial<Record<Provider, boolean>>>({});
  const scroller = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const available = models.filter((m) => connected[m.provider] && isEnabled(m, overrides));
  const results = available.filter((m) => m.name.toLowerCase().includes(q));
  const recent = recentModels.flatMap((id) => available.find((m) => m.id === id) ?? []);
  const sections = PROVIDERS.map((p) => ({ ...p, items: available.filter((m) => m.provider === p.id) })).filter(
    (s) => s.items.length > 0,
  );

  // The section holding the selected model starts open.
  const selected = models.find((m) => m.id === current)?.provider;
  const first = sections.find((s) => s.id === selected)?.id ?? sections[0]?.id;
  const isOpen = (provider: Provider) => toggled[provider] ?? provider === first;
  const toggle = (provider: Provider) => setToggled((t) => ({ ...t, [provider]: !isOpen(provider) }));

  const rows: Row[] = q
    ? results.map((model) => ({ key: model.id, model }))
    : [
        ...recent.map((model) => ({ key: `recent:${model.id}`, model })),
        ...sections.flatMap((s) => [
          { key: s.id, provider: s.id },
          ...(isOpen(s.id) ? s.items.map((model) => ({ key: `${s.id}:${model.id}`, model })) : []),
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
                label={s.label}
                open={isOpen(s.id)}
                cursor={cursorKey === s.id}
                onToggle={() => toggle(s.id)}
              >
                {s.items.map((m, i) =>
                  // `--i` staggers the rows on the way in, `--r` in reverse on the way out.
                  item(m, `${s.id}:${m.id}`, {
                    "--i": Math.min(i, STAGGER_MAX),
                    "--r": Math.min(s.items.length - 1 - i, STAGGER_MAX),
                  } as CSSProperties),
                )}
              </Subscription>
            ))}
          </>
        )}

        {(q ? results.length === 0 : recent.length === 0 && sections.length === 0) && (
          <div className="menu-empty">No models</div>
        )}

        {!q &&
          PROVIDERS.filter((p) => !connected[p.id]).map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              className="menu-item hover-item model-item"
              onClick={() => onConnect(p.section)}
            >
              <span className="menu-item-icon">
                <Plug size={14} />
              </span>
              <span className="menu-item-label">{p.connect}</span>
            </button>
          ))}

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
          if (open && e.target === e.currentTarget) reveal(e.currentTarget.parentElement!);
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
