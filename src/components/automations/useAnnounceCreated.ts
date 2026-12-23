import { formatWhen } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";

/** Shows where a just created automation is, and says when it runs. */
export function useAnnounceCreated() {
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const showToast = useToasts((s) => s.show);
  return (created: Automation) => {
    openPanel("upcoming");
    const next = created.nextRunAt;
    showToast("Automation created", next === null ? undefined : `Next run ${formatWhen(next, created.timezone)}`);
  };
}
