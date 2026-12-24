import { useUi } from "../../store/ui";
import { SectionRow } from "./SectionRow";

/** The way to the bots, under the automations'. */
export function BotsRow() {
  const selected = useUi((s) => s.mainView === "bots");
  const showBots = useUi((s) => s.showBots);

  return <SectionRow title="Bots" tip="Open bots" selected={selected} onSelect={showBots} />;
}
