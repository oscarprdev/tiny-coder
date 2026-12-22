import { useState } from "react";
import { Check, Clipboard } from "lucide-react";
import { reportError } from "../../store/toasts";
import { IconButton } from "../ui/IconButton";

/** Copies `text`; `copied` is true for a moment after. */
export function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      reportError(e);
    }
  };
  return { copied, copy: () => void copy() };
}

/** Copies `text`; shows a tick for a moment. `label` names what it copies ("Copy reply"). */
export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <IconButton label={copied ? "Copied" : label} size="sm" className={className} onClick={copy}>
      {copied ? <Check size={14} /> : <Clipboard size={14} />}
    </IconButton>
  );
}
