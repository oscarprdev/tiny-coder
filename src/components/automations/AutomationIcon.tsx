import type { KeyboardEvent } from "react";
import {
  Bell,
  BookOpen,
  Bug,
  CalendarDays,
  ChartColumn,
  Cloud,
  CodeXml,
  Database,
  FileCheck,
  FlaskConical,
  Gauge,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  KeyRound,
  Languages,
  ListTodo,
  type LucideIcon,
  MessageSquareText,
  PackageCheck,
  Palette,
  RefreshCw,
  Rocket,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  SquareTerminal,
  Unplug,
  Wrench,
  Zap,
} from "lucide-react";
import { AUTOMATION_ICONS, iconOf, moveInGrid, type AutomationIconId } from "../../lib/automationIcons";
import { IconButton } from "../ui/IconButton";
import { Picker } from "./Picker";

const ICONS: Record<AutomationIconId, { label: string; Icon: LucideIcon }> = {
  bolt: { label: "Bolt", Icon: Zap },
  commit: { label: "Commit", Icon: GitCommitHorizontal },
  branch: { label: "Branch", Icon: GitBranch },
  pull: { label: "Pull request", Icon: GitPullRequest },
  code: { label: "Code", Icon: CodeXml },
  terminal: { label: "Terminal", Icon: SquareTerminal },
  bug: { label: "Bug", Icon: Bug },
  flask: { label: "Flask", Icon: FlaskConical },
  fileCheck: { label: "Checked file", Icon: FileCheck },
  todo: { label: "Checklist", Icon: ListTodo },
  search: { label: "Search", Icon: Search },
  wrench: { label: "Wrench", Icon: Wrench },
  refresh: { label: "Refresh", Icon: RefreshCw },
  package: { label: "Package", Icon: PackageCheck },
  unplug: { label: "Unplugged", Icon: Unplug },
  rocket: { label: "Rocket", Icon: Rocket },
  book: { label: "Book", Icon: BookOpen },
  scroll: { label: "Scroll", Icon: ScrollText },
  message: { label: "Message", Icon: MessageSquareText },
  calendar: { label: "Calendar", Icon: CalendarDays },
  bell: { label: "Bell", Icon: Bell },
  chart: { label: "Chart", Icon: ChartColumn },
  gauge: { label: "Gauge", Icon: Gauge },
  globe: { label: "Globe", Icon: Globe },
  shieldCheck: { label: "Shield", Icon: ShieldCheck },
  shieldAlert: { label: "Alert", Icon: ShieldAlert },
  key: { label: "Key", Icon: KeyRound },
  database: { label: "Database", Icon: Database },
  server: { label: "Server", Icon: Server },
  cloud: { label: "Cloud", Icon: Cloud },
  palette: { label: "Palette", Icon: Palette },
  languages: { label: "Languages", Icon: Languages },
};

/** The icon of an automation or a template, in grey: it tells it apart and says nothing of its state. */
export function AutomationIcon({ icon }: { icon: string }) {
  const { Icon } = ICONS[iconOf(icon)];
  return <Icon size={16} className="text-2" />;
}

/** The icon as a button, and all of them in a grid to pick another from. */
export function IconPicker({ icon, onPick }: { icon: string; onPick: (icon: AutomationIconId) => void }) {
  const current = iconOf(icon);
  const { label, Icon } = ICONS[current];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...e.currentTarget.querySelectorAll("button")];
    const next = moveInGrid(e.key, buttons.indexOf(document.activeElement as HTMLButtonElement));
    if (next === null) return;
    e.preventDefault();
    // Not the picker's too, which goes by rows.
    e.stopPropagation();
    buttons[next]?.focus();
  };

  return (
    <Picker label="Icon" className="icon-btn icon-btn-md" width={252} icon={<Icon size={16} role="img" aria-label={label} />}>
      {(close) => (
        <div className="icon-grid" role="group" aria-label="Icons" onKeyDown={onKeyDown}>
          {AUTOMATION_ICONS.map((id) => {
            const { label, Icon } = ICONS[id];
            return (
              <IconButton
                key={id}
                label={label}
                role="menuitemradio"
                aria-checked={id === current}
                active={id === current}
                className={id === current ? "is-checked" : undefined}
                onClick={() => {
                  close();
                  onPick(id);
                }}
              >
                <Icon size={16} />
              </IconButton>
            );
          })}
        </div>
      )}
    </Picker>
  );
}
