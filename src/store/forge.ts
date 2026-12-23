import { FORGES, type ForgeWords } from "../lib/forge";
import { useGit } from "./git";
import { useGitlab } from "./gitlab";
import { useProfile } from "./profile";

/** The words of the forge a folder's `origin` is on; GitHub's until known. */
export function useForge(rootId: string): ForgeWords {
  return useGit((s) => FORGES[s.byProject[rootId]?.overview?.forge ?? "github"]);
}

/** The user's username on the folder's forge, when connected. */
export function useMe(rootId: string): string | null {
  const forge = useForge(rootId);
  const github = useProfile((s) => s.profile?.githubLogin ?? null);
  const gitlab = useGitlab((s) => s.status?.login ?? null);
  return forge.id === "gitlab" ? gitlab : github;
}
