import { Suspense, useEffect } from "react";
import { preloadable } from "../lib/preloadable";
import { useAutomations } from "../store/automations";
import { useBots } from "../store/bots";
import { usePullDialog } from "../store/pullDialog";
import { useUi } from "../store/ui";

// Dialogs stay out of startup and load right after it, so opening one does not wait.
const PullRequestDialog = preloadable(() => import("./pulls/PullRequestDialog").then((m) => m.PullRequestDialog));
const SearchDialog = preloadable(() => import("./search/SearchDialog").then((m) => m.SearchDialog));
const SettingsDialog = preloadable(() => import("./settings/SettingsDialog").then((m) => m.SettingsDialog));
export const CreatePullRequestDialog = preloadable(() =>
  import("./git/CreatePullRequestDialog").then((m) => m.CreatePullRequestDialog),
);
const AutomationDialog = preloadable(() => import("./automations/AutomationDialog").then((m) => m.AutomationDialog));
const RunReport = preloadable(() => import("./automations/RunReport").then((m) => m.RunReport));
const LinkDialog = preloadable(() => import("./automations/LinkDialog").then((m) => m.LinkDialog));
const BotDialog = preloadable(() => import("./bots/BotDialog").then((m) => m.BotDialog));
const CustomActionSheet = preloadable(() => import("./settings/CustomActionSheet").then((m) => m.CustomActionSheet));
const ModelsSheet = preloadable(() => import("./settings/ModelSwitches").then((m) => m.ModelsSheet));
const PRELOAD_MS = 1500;

/** The dialogs opened from anywhere. Each is asked for only while open, behind its own boundary. */
export function Dialogs() {
  const pullOpen = usePullDialog((s) => s.open !== null);
  const automationOpen = useAutomations((s) => s.open !== null);
  const reportOpen = useAutomations((s) => s.report !== null);
  const linkOpen = useAutomations((s) => s.workflow !== null);
  const botFormOpen = useBots((s) => s.form !== null);
  const searchOpen = useUi((s) => s.searchOpen);
  const settingsOpen = useUi((s) => s.settings !== null);
  const quickSheet = useUi((s) => s.quickSheet);
  const closeQuickSheet = useUi((s) => s.closeQuickSheet);

  useEffect(() => {
    // A failed preload is no problem: opening the dialog tries again.
    const timer = window.setTimeout(
      () =>
        void Promise.allSettled(
          [
            PullRequestDialog,
            SearchDialog,
            SettingsDialog,
            CreatePullRequestDialog,
            AutomationDialog,
            RunReport,
            LinkDialog,
            BotDialog,
            CustomActionSheet,
            ModelsSheet,
          ].map((dialog) => dialog.preload()),
        ),
      PRELOAD_MS,
    );
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
      {pullOpen && (
        <Suspense fallback={null}>
          <PullRequestDialog />
        </Suspense>
      )}
      {automationOpen && (
        <Suspense fallback={null}>
          <AutomationDialog />
        </Suspense>
      )}
      {reportOpen && (
        <Suspense fallback={null}>
          <RunReport />
        </Suspense>
      )}
      {linkOpen && (
        <Suspense fallback={null}>
          <LinkDialog />
        </Suspense>
      )}
      {botFormOpen && (
        <Suspense fallback={null}>
          <BotDialog />
        </Suspense>
      )}
      {searchOpen && (
        <Suspense fallback={null}>
          <SearchDialog />
        </Suspense>
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      )}
      {quickSheet && (
        <Suspense fallback={null}>
          {quickSheet.kind === "newAction" ? (
            <CustomActionSheet action={null} onClose={closeQuickSheet} />
          ) : (
            <ModelsSheet provider={quickSheet.provider} onClose={closeQuickSheet} />
          )}
        </Suspense>
      )}
    </>
  );
}
