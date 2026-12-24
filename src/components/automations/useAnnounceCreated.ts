import { formatWhen } from "../../lib/schedule";
import type { Automation } from "../../lib/types";
import { useAutomations } from "../../store/automations";
import { useToasts } from "../../store/toasts";
import { useUi } from "../../store/ui";

/** Shows where a just created automation is: a draft in the gallery, a ready one in Upcoming with when it runs. */
export function useAnnounceCreated() {
  const openPanel = useUi((s) => s.openAutomationsPanel);
  const showToast = useToasts((s) => s.show);
  const resetGallery = useAutomations((s) => s.resetGallery);
  return (created: Automation) => {
    if (created.paused) {
      // Newest first there, while All could have it pages away.
      resetGallery("draft");
      return showToast("Created as draft");
    }
    openPanel("upcoming");
    const next = created.nextRunAt;
    showToast("Automation created", next === null ? undefined : `Next run ${formatWhen(next, created.timezone)}`);
  };
}
