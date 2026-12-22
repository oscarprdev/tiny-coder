import { lazy, Suspense, useEffect } from "react";
import { usePullDialog } from "../store/pullDialog";
import { useUi } from "../store/ui";

// Dialogs stay out of startup and load right after it, so opening one does not wait.
const loadPullRequest = () => import("./pulls/PullRequestDialog").then((m) => ({ default: m.PullRequestDialog }));
const loadSearch = () => import("./search/SearchDialog").then((m) => ({ default: m.SearchDialog }));
const loadSettings = () => import("./settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog }));
const loadCreatePullRequest = () =>
  import("./git/CreatePullRequestDialog").then((m) => ({ default: m.CreatePullRequestDialog }));
const PullRequestDialog = lazy(loadPullRequest);
const SearchDialog = lazy(loadSearch);
const SettingsDialog = lazy(loadSettings);
export const CreatePullRequestDialog = lazy(loadCreatePullRequest);
const PRELOAD_MS = 1500;

/** The dialogs opened from anywhere. Each is asked for only while open, behind its own boundary. */
export function Dialogs() {
  const pullOpen = usePullDialog((s) => s.open !== null);
  const searchOpen = useUi((s) => s.searchOpen);
  const settingsOpen = useUi((s) => s.settings !== null);

  useEffect(() => {
    // A failed preload is no problem: opening the dialog tries again.
    const timer = window.setTimeout(
      () => void Promise.allSettled([loadPullRequest(), loadSearch(), loadSettings(), loadCreatePullRequest()]),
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
