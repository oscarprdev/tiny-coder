import { useState } from "react";
import { Check, Clipboard } from "lucide-react";
import { reportError } from "../../store/toasts";
import { IconButton } from "../ui/IconButton";

/** Copies `text`; `copied` is true for a moment after. `copy` resolves to whether it did. */
export function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    }
  };
  return { copied, copy };
}

interface CopyButtonProps {
  text: string;
  /** Names what it copies ("Copy reply"). */
  label: string;
  className?: string;
  /** Once the clipboard has it. */
  onCopied?: () => void;
}

/** Copies `text`; shows a tick for a moment. */
export function CopyButton({ text, label, className, onCopied }: CopyButtonProps) {
  const { copied, copy } = useCopy(text);
  return (
    <IconButton label={copied ? "Copied" : label} size="sm" className={className} onClick={() => void copy().then((ok) => ok && onCopied?.())}>
      {copied ? <Check size={14} /> : <Clipboard size={14} />}
    </IconButton>
  );
}
