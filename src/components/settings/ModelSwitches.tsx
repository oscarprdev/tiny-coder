import { isEnabled } from "../../lib/models";
import type { Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useModels } from "../../store/models";
import { Switch } from "../ui/Switch";

/** A provider's models, each switched on or off for the model picker. */
export function ModelSwitches({ provider }: { provider: Provider }) {
  const models = useAi((s) => s.models);
  const overrides = useModels((s) => s.overrides);
  const setEnabled = useModels((s) => s.setEnabled);

  return (
    <div className="settings-panel">
      <h3>Models</h3>
      <div className="settings-card is-column model-settings">
        {models
          .filter((m) => m.provider === provider)
          .map((m) => (
            // A label, so the whole row flips the switch.
            <label key={m.id} className="settings-card-row model-setting">
              <span className="settings-card-title">{m.name}</span>
              <Switch label={m.name} checked={isEnabled(m, overrides)} onChange={(on) => setEnabled(m, on)} />
            </label>
          ))}
      </div>
    </div>
  );
}
