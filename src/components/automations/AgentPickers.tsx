// The model, effort and permission pickers of a form. Picking here changes nothing of the chat's.
import { effortName } from "../../lib/effort";
import { effortFor } from "../../lib/models";
import { permissionName } from "../../lib/permission";
import { providerOf, PROVIDERS } from "../../lib/providers";
import type { Permission, Provider } from "../../lib/types";
import { useAi } from "../../store/ai";
import { useUi } from "../../store/ui";
import { EffortItems, effortLevels } from "../chat/EffortPicker";
import { ModelList } from "../chat/ModelPicker";
import { PermissionItems, permissionFor, useFullAccessAsk } from "../chat/PermissionPicker";
import { ProviderIcon } from "../ui/ProviderIcon";
import { Picker } from "./Picker";

interface ModelEffortProps {
  model: string;
  effort: string;
  /** Which side of its button a menu lines up with. */
  align?: "start" | "end";
  invalid?: boolean;
  onChange: (change: { model?: string; effort?: string }) => void;
}

export function ModelEffortPickers({ model, effort: chosen, align = "end", invalid, onChange }: ModelEffortProps) {
  const info = useAi((s) => s.models.find((m) => m.id === model));
  const openSettings = useUi((s) => s.openSettings);
  const openQuickSheet = useUi((s) => s.openQuickSheet);
  const effort = effortFor(chosen, info);

  return (
    <>
      <Picker
        label="Model"
        className="composer-model model-trigger"
        align={align}
        width={268}
        invalid={invalid}
        icon={<ProviderIcon provider={providerOf(model)} size={13} />}
        value={info?.name ?? model}
        caret
      >
        {(close) => (
          <ModelList
            current={model}
            onPick={(picked) => {
              close();
              onChange({ model: picked });
            }}
            onManage={(managed) => {
              close();
              openQuickSheet({ kind: "models", provider: managed });
            }}
            onConnect={() => {
              close();
              openSettings("providers");
            }}
          />
        )}
      </Picker>
      {effortLevels(info).length > 0 && (
        <Picker label="Effort" className="composer-effort model-trigger" align={align} width={188} value={effortName(effort)}>
          {(close) => (
            <EffortItems
              model={info}
              current={effort}
              onPick={(picked) => {
                close();
                onChange({ effort: picked });
              }}
            />
          )}
        </Picker>
      )}
    </>
  );
}

interface PermissionChoiceProps {
  provider: Provider;
  value: Permission;
  onChange: (permission: Permission) => void;
}

/** Full access not yet allowed asks first. */
export function PermissionChoice({ provider, value, onChange }: PermissionChoiceProps) {
  const permission = permissionFor(value, provider);
  const full = useFullAccessAsk(onChange);

  return (
    <>
      {PROVIDERS[provider].permissions.length > 0 && (
        <Picker label="Permission" className="composer-effort model-trigger" align="end" width={208} value={permissionName(permission)}>
          {(close) => (
            <PermissionItems
              provider={provider}
              current={permission}
              onPick={(picked) => {
                close();
                full.pick(picked);
              }}
            />
          )}
        </Picker>
      )}
      {full.dialog}
    </>
  );
}
