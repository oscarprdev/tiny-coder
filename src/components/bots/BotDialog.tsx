import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Plus, X } from "lucide-react";
import { ABILITIES, ABILITY_IDS, forgeText, newBotProject, withAbility } from "../../lib/bots";
import { sameJson } from "../../lib/equal";
import { toAppError } from "../../lib/ipc";
import { providerOf, PROVIDERS } from "../../lib/providers";
import type { Bot, BotInput, BotProject, Provider } from "../../lib/types";
import { useBots } from "../../store/bots";
import { useForge } from "../../store/forge";
import { useModelFor } from "../../store/models";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ModelEffortPickers, PermissionChoice } from "../automations/AgentPickers";
import { Picker } from "../automations/Picker";
import { useFullAccessGate } from "../chat/PermissionPicker";
import { SettingList, SettingsPanel, SettingsSheet, SettingSwitch, SheetBody, SheetFoot } from "../settings/parts";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { MenuItem } from "../ui/Menu";

/** A bot's form, new or saved. */
export function BotDialog() {
  const form = useBots((s) => s.form);
  const bot = useBots((s) => s.list?.find((b) => b.id === s.form?.id));
  const close = useBots((s) => s.closeForm);
  // Deleted meanwhile, it just goes.
  if (!form || (form.id !== null && !bot)) return null;
  return (
    <SettingsSheet key={form.id ?? "new"} title={bot ? "Edit bot" : "New bot"} first hasFoot onClose={close}>
      {(fade) => <BotForm bot={bot ?? null} close={fade} />}
    </SettingsSheet>
  );
}

function BotForm({ bot, close }: { bot: Bot | null; close: () => void }) {
  const save = useBots((s) => s.save);
  const open = useBots((s) => s.open);
  const projects = useWorkspace((s) => s.projects);
  const startModel = useModelFor(null);
  const startEffort = useUi((s) => s.lastEffort);
  const key = bot?.id ?? "new";
  const stored = useBots((s) => s.drafts[key]);
  const setDraft = useBots((s) => s.setDraft);
  const base: BotInput = {
    name: bot?.name ?? "",
    instructions: bot?.instructions ?? "",
    model: bot?.model ?? startModel,
    effort: bot?.effort ?? startEffort,
    projects: bot?.projects ?? [],
  };
  /** What it shows while it saves and fades, as the draft is dropped by then. */
  const [last, setLast] = useState<BotInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const gate = useFullAccessGate();
  const nameId = useId();
  const instructionsId = useId();

  // One removed meanwhile just leaves.
  const present = (input: BotInput, known = projects): BotInput => ({
    ...input,
    projects: input.projects.filter((p) => known.some((k) => k.id === p.projectId)),
  });
  const draft = last ?? present(stored ?? base);
  const picked = draft.projects;
  /** What the draft says by now: the question about Full access answers later. */
  const current = () => present(useBots.getState().drafts[key] ?? base, useWorkspace.getState().projects);
  const left = projects.filter((known) => !picked.some((p) => p.projectId === known.id));
  const provider = providerOf(draft.model);
  const hasTools = PROVIDERS[provider].mcp;
  const blocked = !draft.name.trim() || !hasTools;

  const update = (change: Partial<BotInput>) => {
    const next = { ...current(), ...change };
    setDraft(key, sameJson(next, base) ? null : next);
    setError(null);
  };
  const updateProject = (projectId: string, change: (project: BotProject) => Partial<BotProject>) =>
    update({ projects: current().projects.map((p) => (p.projectId === projectId ? { ...p, ...change(p) } : p)) });

  const rows = useRef<HTMLDivElement>(null);
  /** Selects, inside the rows, what gets the focus once they are drawn again. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusNext.current === null) return;
    rows.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });
  const firstControl = (projectId: string) => `[data-project="${projectId}"] button`;
  const removeProject = (at: number) => {
    const near = picked[at + 1] ?? picked[at - 1];
    focusNext.current = near ? `[data-project="${near.projectId}"] [aria-label="Remove"]` : ":scope > button";
    update({ projects: picked.filter((_, i) => i !== at) });
  };
  const makeHome = (project: BotProject) => {
    focusNext.current = firstControl(project.projectId);
    update({ projects: [project, ...picked.filter((p) => p !== project)] });
  };

  const submit = async () => {
    if (blocked || saving) return;
    setSaving(true);
    setError(null);
    setLast(draft);
    try {
      const saved = await save(bot?.id ?? null, draft);
      if (!bot) void open(saved.id);
      close();
    } catch (failure) {
      setError(toAppError(failure).message);
      setSaving(false);
      setLast(null);
    }
  };

  const cancel = () => {
    setLast(draft);
    setDraft(key, null);
    close();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !e.metaKey || e.nativeEvent.isComposing) return;
    // Menus and questions are portals: their keys bubble here too.
    if (!e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    void submit();
  };

  return (
    <>
      {/* Both halves of the sheet, for ⌘Enter from either. */}
      <div className="bot-form" onKeyDown={onKeyDown}>
        <SheetBody>
          <div className="field">
            <label htmlFor={nameId}>Name</label>
            <input
              id={nameId}
              value={draft.name}
              maxLength={60}
              autoFocus={!bot}
              onChange={(e) => update({ name: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={instructionsId}>Instructions</label>
            <textarea
              id={instructionsId}
              value={draft.instructions}
              rows={5}
              maxLength={8000}
              aria-describedby={`${instructionsId}-hint`}
              onChange={(e) => update({ instructions: e.target.value })}
            />
            <span id={`${instructionsId}-hint`}>What it is for and how it works.</span>
          </div>
          <div className="settings-sheet-group">
            <div className="bot-picks">
              <ModelEffortPickers model={draft.model} effort={draft.effort} align="start" invalid={!hasTools} onChange={update} />
            </div>
            {!hasTools && (
              <span className="field-error" role="alert">
                Can't use the app's tools
              </span>
            )}
          </div>
          <SettingsPanel title="Projects">
            <div className="bot-projects" ref={rows}>
              {picked.map((project, i) => (
                <ProjectPolicy
                  key={project.projectId}
                  project={project}
                  name={projects.find((p) => p.id === project.projectId)?.name ?? ""}
                  isHome={i === 0}
                  provider={provider}
                  gate={gate.ask}
                  onChange={(change) => updateProject(project.projectId, change)}
                  onMakeHome={() => makeHome(project)}
                  onRemove={() => removeProject(i)}
                />
              ))}
              {projects.length === 0 && <p className="settings-note">Open a project first</p>}
              {left.length > 0 && (
                <Picker label="Project" value="Add project" icon={<Plus size={14} />} className="btn btn-sm" width={220}>
                  {(shut) => (
                    <div className="menu-scroll">
                      {left.map((p) => (
                        <MenuItem
                          key={p.id}
                          label={p.name}
                          onSelect={() => {
                            shut();
                            focusNext.current = firstControl(p.id);
                            update({ projects: [...picked, newBotProject(p.id)] });
                          }}
                        />
                      ))}
                    </div>
                  )}
                </Picker>
              )}
            </div>
          </SettingsPanel>
        </SheetBody>
        <SheetFoot>
          {error && (
            <span className="field-error" role="alert">
              {error}
            </span>
          )}
          <div className="settings-actions">
            <button type="button" className="btn" onClick={cancel}>
              Cancel
            </button>
            <Button className="btn btn-primary" busy={saving} disabled={blocked} onClick={() => void submit()}>
              {bot ? "Save" : "Create"}
            </Button>
          </div>
        </SheetFoot>
      </div>
      {/* Outside the form: a ⌘Enter on the question must not save. */}
      {gate.dialog}
    </>
  );
}

interface ProjectPolicyProps {
  project: BotProject;
  name: string;
  isHome: boolean;
  /** The model's, which says what levels there are. */
  provider: Provider;
  gate: ReturnType<typeof useFullAccessGate>["ask"];
  onChange: (change: (project: BotProject) => Partial<BotProject>) => void;
  onMakeHome: () => void;
  onRemove: () => void;
}

/** What the bot may do in one of its projects. */
function ProjectPolicy({ project, name, isHome, provider, gate, onChange, onMakeHome, onRemove }: ProjectPolicyProps) {
  const forge = useForge(project.projectId);
  const nameId = useId();
  const { can, permission } = project;

  return (
    <div className="settings-sheet-group" role="group" aria-labelledby={nameId} data-project={project.projectId}>
      <div className="bot-project-head">
        <span id={nameId} className="truncate">
          {name}
        </span>
        {isHome && <span className="connection-tag">Home</span>}
        <div className="bot-project-actions">
          <PermissionChoice provider={provider} value={permission} onChange={(to) => onChange(() => ({ permission: to }))} />
          <button
            type="button"
            className="btn btn-sm"
            aria-describedby={nameId}
            onClick={() => gate("full", () => onChange(() => ({ permission: "full", can: ABILITY_IDS })))}
          >
            Allow all
          </button>
          {!isHome && (
            <button type="button" className="btn btn-sm" aria-describedby={nameId} onClick={onMakeHome}>
              Make home
            </button>
          )}
          <IconButton label="Remove" size="sm" aria-describedby={nameId} onClick={onRemove}>
            <X size={13} />
          </IconButton>
        </div>
      </div>
      <SettingList>
        {ABILITY_IDS.map((id) => {
          const { name, hint, needs, full } = ABILITIES[id];
          return (
            <SettingSwitch
              key={id}
              label={forgeText(name, forge)}
              hint={hint}
              checked={can.includes(id)}
              disabled={needs !== undefined && !can.includes(needs)}
              onChange={(on) =>
                gate(on && full ? "full" : "edit", () => onChange((p) => ({ can: withAbility(p.can, id, on) })))
              }
            />
          );
        })}
      </SettingList>
      {permission === "full" && (
        <p className="settings-note">With Full access its agents have a terminal, so they can also merge or push by themselves.</p>
      )}
    </div>
  );
}
