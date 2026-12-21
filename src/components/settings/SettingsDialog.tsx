import { useEffect, type ReactNode } from "react";
import { Sparkles, UserRound, X } from "lucide-react";
import { type SettingsSection, useUi } from "../../store/ui";
import { HoverList } from "../ui/HoverList";
import { IconButton } from "../ui/IconButton";
import { AccountSection } from "./AccountSection";
import { AiSection } from "./AiSection";

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: "account", label: "Account", icon: <UserRound size={15} /> },
  { id: "ai", label: "AI", icon: <Sparkles size={15} /> },
];

/** ⌘,: account and AI settings. */
export function SettingsDialog() {
  const section = useUi((s) => s.settings);
  if (!section) return null;
  return <Dialog section={section} />;
}

function Dialog({ section }: { section: SettingsSection }) {
  const close = useUi((s) => s.closeSettings);
  const select = useUi((s) => s.setSettingsSection);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <div className="settings-overlay" onMouseDown={close}>
      <div className="settings" role="dialog" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-title">Settings</div>
          <HoverList className="settings-menu">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`settings-nav-item hover-item${section === s.id ? " is-active" : ""}`}
                aria-current={section === s.id ? "page" : undefined}
                onClick={() => select(s.id)}
              >
                {s.icon}
                {s.label}
              </button>
            ))}
          </HoverList>
        </nav>
        <div className="settings-body">
          <div className="settings-close">
            <IconButton label="Close settings" shortcut="Esc" onClick={close}>
              <X size={16} />
            </IconButton>
          </div>
          {section === "account" ? <AccountSection /> : <AiSection />}
        </div>
      </div>
    </div>
  );
}
