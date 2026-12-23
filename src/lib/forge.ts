import { githubAvatar } from "../components/ui/Avatar";
import type { Forge, MergeMethod, PullAction } from "./types";

export interface MergeMethodWords {
  label: string;
  /** On the button that merges at once. */
  action: string;
  about: string;
}

export interface PullActionWords {
  label: string;
  done: string;
  failed: string;
}

/** What GitHub and GitLab call the same things. Read it with `useForge`. */
export interface ForgeWords {
  id: Forge;
  name: string;
  /** "pull request". */
  noun: string;
  /** "Pull request". */
  title: string;
  /** `#12` or `!12`. */
  ref: (number: number) => string;
  openLabel: string;
  actions: Record<PullAction, PullActionWords>;
  /** The merge item of a row's menu. */
  mergeItem: string;
  merged: string;
  created: string;
  createFailed: string;
  methods: Record<MergeMethod, MergeMethodWords>;
  /** A commit's page with what ran for it. */
  checksUrl: (commitUrl: string) => string;
  /** The picture of someone known only by their username; null shows initials. */
  avatar: (login: string) => string | null;
  /** It can run every job of a run again, not only those that didn't pass. */
  rerunsAll: boolean;
}

const READY: PullActionWords = { label: "Ready for review", done: "Marked ready for review", failed: "Ready for review failed" };
const DRAFT: PullActionWords = { label: "Convert to draft", done: "Converted to draft", failed: "Convert to draft failed" };
const SQUASH: MergeMethodWords = { label: "Squash", action: "Squash and merge", about: "Combines every commit into one." };

export const FORGES: Record<Forge, ForgeWords> = {
  github: {
    id: "github",
    name: "GitHub",
    noun: "pull request",
    title: "Pull request",
    ref: (number) => `#${number}`,
    openLabel: "Open on GitHub",
    actions: {
      ready: READY,
      draft: DRAFT,
      close: { label: "Close pull request", done: "Closed pull request", failed: "Close failed" },
      reopen: { label: "Reopen pull request", done: "Reopened pull request", failed: "Reopen failed" },
    },
    mergeItem: "Merge pull request",
    merged: "Merged pull request",
    created: "Created pull request",
    createFailed: "Create pull request failed",
    methods: {
      merge: { label: "Merge commit", action: "Merge pull request", about: "Keeps every commit and adds a merge commit." },
      squash: SQUASH,
      rebase: { label: "Rebase", action: "Rebase and merge", about: "Adds every commit to the base, without a merge commit." },
    },
    checksUrl: (url) => `${url}/checks`,
    avatar: githubAvatar,
    rerunsAll: true,
  },
  gitlab: {
    id: "gitlab",
    name: "GitLab",
    noun: "merge request",
    title: "Merge request",
    ref: (number) => `!${number}`,
    openLabel: "Open on GitLab",
    actions: {
      ready: READY,
      draft: DRAFT,
      close: { label: "Close merge request", done: "Closed merge request", failed: "Close failed" },
      reopen: { label: "Reopen merge request", done: "Reopened merge request", failed: "Reopen failed" },
    },
    mergeItem: "Merge",
    merged: "Merged",
    created: "Created merge request",
    createFailed: "Create merge request failed",
    methods: {
      merge: { label: "Merge commit", action: "Merge", about: "Keeps every commit and adds a merge commit." },
      squash: SQUASH,
      // GitLab's way for a project without merge commits.
      rebase: { label: "Fast-forward", action: "Fast-forward", about: "Moves the base to the last commit, without a merge commit." },
    },
    checksUrl: (url) => `${url}/pipelines`,
    avatar: () => null,
    rerunsAll: false,
  },
};
