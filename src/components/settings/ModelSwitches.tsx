import { useState } from "react";
import { isEnabled } from "../../lib/models";
import { PROVIDERS } from "../../lib/providers";
import type { ModelInfo, Provider } from "../../lib/types";
import { useEscape } from "../../lib/useEscape";
import { useAi } from "../../store/ai";
import { useModels } from "../../store/models";
import { useUi } from "../../store/ui";
import { SearchField } from "../ui/SearchField";
import { SettingList, SettingsPanel, SettingsSheet, SettingSwitch } from "./parts";

/** A provider's models, each switched on or off for the model picker. Opened from its card or from the picker. */
export function ModelsSheet({ provider, onClose }: { provider: Provider; onClose: () => void }) {
  const [query, setQuery] = useState("");
  // Above the sheet's own Esc only while there is something to clear.
  useEscape(() => setQuery(""), query !== "");

  return (
    <SettingsSheet
      title={`${PROVIDERS[provider].name} models`}
      lead="Choose which ones the model picker offers."
      onClose={onClose}
      top={<SearchField autoFocus value={query} label="Search models" placeholder="Search models…" onChange={setQuery} />}
    >
      {() => <ModelSwitches provider={provider} query={query} />}
    </SettingsSheet>
  );
}

function ModelSwitches({ provider, query }: { provider: Provider; query: string }) {
  const models = useAi((s) => s.models);
  const recentModels = useUi((s) => s.recentModels);

  const q = query.trim().toLowerCase();
  const all = models.filter((m) => m.provider === provider && m.name.toLowerCase().includes(q));
  // A switched-off one stays, so it doesn't leave from under the pointer.
  const recent = recentModels.flatMap((id) => all.find((m) => m.id === id) ?? []);

  return (
    <>
      {recent.length > 0 && <ModelList title="Recently used" models={recent} />}
      {all.length > 0 ? (
        <ModelList title="All models" models={all} />
      ) : (
        <p className="settings-note" role="status">
          No models match
        </p>
      )}
    </>
  );
}

function ModelList({ title, models }: { title: string; models: ModelInfo[] }) {
  const overrides = useModels((s) => s.overrides);
  const setEnabled = useModels((s) => s.setEnabled);

  return (
    <SettingsPanel title={title}>
      <SettingList>
        {models.map((m) => (
          <SettingSwitch
            key={m.id}
            label={m.name}
            hint={m.description}
            inline
            checked={isEnabled(m, overrides)}
            onChange={(on) => setEnabled(m, on)}
          />
        ))}
      </SettingList>
    </SettingsPanel>
  );
}
