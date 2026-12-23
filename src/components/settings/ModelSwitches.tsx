import { isEnabled } from "../../lib/models";
import type { Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useModels } from "../../store/models";
import { SettingList, SettingsPanel, SettingSwitch } from "./parts";

/**
 * A provider's models, each switched on or off for the model picker. Not shown once its CLI is known
 * not to be usable.
 */
export function ModelSwitches({ provider }: { provider: Provider }) {
  const models = useAi((s) => s.models);
  const overrides = useModels((s) => s.overrides);
  const setEnabled = useModels((s) => s.setEnabled);
  const state = useAi((s) => s.providers[provider].status?.state);
  const own = models.filter((m) => m.provider === provider);
  if (own.length === 0 || state === "loggedOut" || state === "notInstalled") return null;

  return (
    <SettingsPanel title="Models" note="Choose which ones the model picker offers.">
      <SettingList>
        {own.map((m) => (
          <SettingSwitch key={m.id} label={m.name} checked={isEnabled(m, overrides)} onChange={(on) => setEnabled(m, on)} />
        ))}
      </SettingList>
    </SettingsPanel>
  );
}
