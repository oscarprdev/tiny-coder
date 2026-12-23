import { isEnabled } from "../../lib/models";
import type { Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useModels } from "../../store/models";
import { SettingList, SettingSwitch } from "./parts";

/** A provider's models, each switched on or off for the model picker. */
export function ModelSwitches({ provider }: { provider: Provider }) {
  const models = useAi((s) => s.models);
  const overrides = useModels((s) => s.overrides);
  const setEnabled = useModels((s) => s.setEnabled);

  return (
    <>
      <p className="settings-note">Choose which ones the model picker offers.</p>
      <SettingList>
        {models
          .filter((m) => m.provider === provider)
          .map((m) => (
            <SettingSwitch key={m.id} label={m.name} checked={isEnabled(m, overrides)} onChange={(on) => setEnabled(m, on)} />
          ))}
      </SettingList>
    </>
  );
}
