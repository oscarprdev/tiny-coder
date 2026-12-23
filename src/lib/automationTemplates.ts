// The examples the Automations view starts from.
import type { AutomationIconId } from "./automationIcons";
import { isBelow, permissionName } from "./permission.ts";
import { PROVIDERS } from "./providers.ts";
import type { AutomationCategory, Permission, Provider } from "./types";

export type TemplateId =
  | "reviewCommits"
  | "fixTests"
  | "fixTypes"
  | "missingTests"
  | "updateDependencies"
  | "updateDocs"
  | "deadCode"
  | "triageTodos"
  | "standup"
  | "weeklySummary"
  | "changelog"
  | "auditDependencies"
  | "findSecrets"
  | "reviewRisks";

/** What it is about. The featured ones are marked apart, as each is about something too. */
export type TemplateCategory = Exclude<AutomationCategory, "featured">;

export interface AutomationTemplate {
  id: TemplateId;
  icon: AutomationIconId;
  name: string;
  description: string;
  prompt: string;
  category: TemplateCategory;
  featured?: boolean;
  /** Days by name, as `toCron` writes them. */
  cron: string;
  /** It reads the history, for which some providers need more than for reading files. */
  git?: boolean;
  /** What a run leaves behind, which says the permission it needs. */
  outcome: "Report" | "Edits files" | "Runs commands";
}

const WEEKDAYS = "mon,tue,wed,thu,fri";

export const TEMPLATES: AutomationTemplate[] = [
  {
    id: "reviewCommits",
    icon: "commit",
    name: "Review recent commits",
    description: "Reads what was committed since the last working day and reports bugs and risks.",
    prompt:
      "Review the commits made since the last working day, using git log and git diff.\nReport bugs, risky changes and missing tests, the most serious first, each with its file and line.\nDon't change any file. If there are no commits, say so and stop.",
    category: "quality",
    featured: true,
    cron: `0 9 * * ${WEEKDAYS}`,
    git: true,
    outcome: "Report",
  },
  {
    id: "fixTests",
    icon: "bug",
    name: "Fix failing tests",
    description: "Runs the test suite, fixes what fails and explains what was wrong.",
    prompt:
      "Run the project's tests. If any fail, find the cause and fix it in the code, not by weakening the test, then run them again.\nFinish with what was wrong and what you changed. Don't commit.",
    category: "quality",
    featured: true,
    cron: "0 7 * * *",
    outcome: "Runs commands",
  },
  {
    id: "fixTypes",
    icon: "fileCheck",
    name: "Fix lint and type errors",
    description: "Runs the linter and the type checker, and clears what they report.",
    prompt:
      "Run the project's linter and type checker. Fix what they report without turning rules off or silencing errors, then run them again.\nFinish with a short list of what you fixed and what is left. Don't commit.",
    category: "quality",
    cron: "0 8 * * *",
    outcome: "Runs commands",
  },
  {
    id: "missingTests",
    icon: "flask",
    name: "Find missing tests",
    description: "Looks for important code that no test covers and says what to test first.",
    prompt:
      "Find the most important behaviour in this project that no test covers.\nList at most ten cases, the riskiest first: the file, what could break and the test that would catch it.\nDon't change any file.",
    category: "quality",
    cron: "0 10 * * mon",
    outcome: "Report",
  },
  {
    id: "updateDependencies",
    icon: "package",
    name: "Update dependencies",
    description: "Takes minor and patch updates, runs the checks and fixes what breaks.",
    prompt:
      "Update this project's outdated dependencies to their latest minor or patch version. Leave major versions alone.\nRun the build and the tests, and fix what breaks. Undo an update you can't make work.\nFinish with what was updated, and the major versions that are waiting. Don't commit.",
    category: "maintenance",
    featured: true,
    cron: "0 8 * * mon",
    outcome: "Runs commands",
  },
  {
    id: "updateDocs",
    icon: "book",
    name: "Keep the docs current",
    description: "Compares the docs with this week's changes and corrects what is out of date.",
    prompt:
      "Look at what changed in the last seven days with git log and git diff, and compare it with the README and the docs.\nCorrect what is no longer true, in the style the docs already have. Change documentation only, not code.\nFinish with what you corrected.",
    category: "maintenance",
    featured: true,
    cron: "0 16 * * fri",
    git: true,
    outcome: "Edits files",
  },
  {
    id: "deadCode",
    icon: "unplug",
    name: "Find dead code",
    description: "Lists files, exports and dependencies that nothing uses any more.",
    prompt:
      "Find code in this project that nothing uses: files, exports, functions and dependencies.\nCheck each one for dynamic uses before listing it, and say how sure you are.\nDon't change any file.",
    category: "maintenance",
    cron: "0 10 * * wed",
    outcome: "Report",
  },
  {
    id: "triageTodos",
    icon: "todo",
    name: "Triage TODOs",
    description: "Collects the TODO and FIXME comments and sorts them by what matters.",
    prompt:
      "Collect the TODO, FIXME and HACK comments in this project.\nGroup them into fix now, plan and delete, each with its file and line and one sentence of why.\nDon't change any file.",
    category: "maintenance",
    cron: "0 11 * * mon",
    outcome: "Report",
  },
  {
    id: "weeklySummary",
    icon: "calendar",
    name: "Weekly summary",
    description: "Sums up the week's commits in words anyone on the team can follow.",
    prompt:
      "Summarize what was committed to this project in the last seven days, using git log.\nGroup it by feature, fix and maintenance, in plain words for someone who doesn't read the code, and end with what looks unfinished.\nDon't change any file.",
    category: "reports",
    featured: true,
    cron: "0 17 * * fri",
    git: true,
    outcome: "Report",
  },
  {
    id: "standup",
    icon: "message",
    name: "Stand-up notes",
    description: "Turns yesterday's work into notes that are ready to read out.",
    prompt:
      "Write my stand-up notes from the commits since the last working day and the changes not committed yet.\nThree short parts: done, in progress and anything that looks blocked. Don't change any file.",
    category: "reports",
    cron: `30 8 * * ${WEEKDAYS}`,
    git: true,
    outcome: "Report",
  },
  {
    id: "changelog",
    icon: "scroll",
    name: "Draft the changelog",
    description: "Adds the week's changes that users notice to the changelog.",
    prompt:
      "Add the changes of the last seven days that users would notice to the unreleased part of CHANGELOG.md, using git log.\nKeep the file's format, or create it if there is none, and skip what it already lists. Change no other file.",
    category: "reports",
    cron: "0 15 * * fri",
    git: true,
    outcome: "Edits files",
  },
  {
    id: "auditDependencies",
    icon: "shieldCheck",
    name: "Audit dependencies",
    description: "Runs the package manager's audit and says which findings affect this project.",
    prompt:
      "Run the security audit of this project's package manager.\nFor each finding say whether this project uses the affected code, how serious it is here and which version fixes it.\nDon't change any file.",
    category: "security",
    featured: true,
    cron: "0 9 * * mon",
    outcome: "Runs commands",
  },
  {
    id: "findSecrets",
    icon: "key",
    name: "Look for leaked secrets",
    description: "Checks the code and recent commits for keys, tokens and passwords.",
    prompt:
      "Look for keys, tokens, passwords and private certificates in this project's files and in the commits of the last day.\nReport the file and line of each and what kind of secret it is, never the secret itself. Leave out examples and test values.\nDon't change any file.",
    category: "security",
    cron: "0 18 * * *",
    git: true,
    outcome: "Report",
  },
  {
    id: "reviewRisks",
    icon: "shieldAlert",
    name: "Review risky changes",
    description: "Checks the week's changes for injection, unsafe paths and missing permission checks.",
    prompt:
      "Review the changes of the last seven days for security problems: injection, unsafe paths, missing permission checks, secrets in logs and unsafe input.\nReport only what can be exploited, with the file, the line, how, and the fix. Don't change any file.",
    category: "security",
    cron: "0 14 * * thu",
    git: true,
    outcome: "Report",
  },
];

/** The lowest level at which nothing a template does is denied: what runs tests or installs has to have Full access. */
export function neededPermission({ outcome, git }: Pick<AutomationTemplate, "outcome" | "git">, provider: Provider): Permission {
  if (outcome === "Runs commands") return "full";
  const toRead = git ? PROVIDERS[provider].gitFrom : "readOnly";
  return outcome === "Edits files" && isBelow(toRead, "edit") ? "edit" : toRead;
}

/** What to say of a prompt that is still a template's and has less than it needs; `null` when it has enough. */
export function permissionNote(prompt: string, permission: Permission, provider: Provider): string | null {
  const template = TEMPLATES.find((t) => t.prompt === prompt.trim());
  const needed = template && neededPermission(template, provider);
  if (!needed || !isBelow(permission, needed)) return null;
  return `Needs ${permissionName(needed)}: it ${needed === "edit" ? "edits files" : "runs commands"}.`;
}
