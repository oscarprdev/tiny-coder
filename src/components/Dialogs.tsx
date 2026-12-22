import { Suspense, useEffect } from "react";
import { preloadable } from "../lib/preloadable";
import { usePullDialog } from "../store/pullDialog";
import { useUi } from "../store/ui";

// Dialogs stay out of startup and load right after it, so opening one does not wait.
const PullRequestDialog = preloadable(() => import("./pulls/PullRequestDialog").then((m) => m.PullRequestDialog));
const SearchDialog = preloadable(() => import("./search/SearchDialog").then((m) => m.SearchDialog));
const SettingsDialog = preloadable(() => import("./settings/SettingsDialog").then((m) => m.SettingsDialog));
export const CreatePullRequestDialog = preloadable(() =>
  import("./git/CreatePullRequestDialog").then((m) => m.CreatePullRequestDialog),
);
const PRELOAD_MS = 1500;

/** The dialogs opened from anywhere. Each is asked for only while open, behind its own boundary. */
export function Dialogs() {
  const pullOpen = usePullDialog((s) => s.open !== null);
  const searchOpen = useUi((s) => s.searchOpen);
  const settingsOpen = useUi((s) => s.settings !== null);

  useEffect(() => {
    // A failed preload is no problem: opening the dialog tries again.
    const timer = window.setTimeout(
      () =>
        void Promise.allSettled(
          [PullRequestDialog, SearchDialog, SettingsDialog, CreatePullRequestDialog].map((dialog) => dialog.preload()),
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
    </>
  );
}
