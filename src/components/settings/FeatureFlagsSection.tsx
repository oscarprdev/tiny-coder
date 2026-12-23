import { FEATURES, isFeatureOn } from "../../lib/features";
import { useFeatures } from "../../store/features";
import { SettingList, SettingsPage, SettingSwitch } from "./parts";

export function FeatureFlagsSection() {
  const overrides = useFeatures((s) => s.overrides);
  const set = useFeatures((s) => s.set);
  return (
    <SettingsPage title="Feature flags" lead="Turn features on or off.">
      <SettingList>
        {FEATURES.map(({ id, label, hint }) => (
          <SettingSwitch key={id} label={label} hint={hint} inline checked={isFeatureOn(id, overrides)} onChange={(on) => set(id, on)} />
        ))}
      </SettingList>
    </SettingsPage>
  );
}
