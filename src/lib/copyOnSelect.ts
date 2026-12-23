import { useFeatures } from "../store/features";
import { isFeatureOn } from "./features";

function selectedText(surface: Element): string {
  const focused = document.activeElement;
  if (focused instanceof HTMLTextAreaElement) return focused.value.slice(focused.selectionStart, focused.selectionEnd);
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.getRangeAt(0).intersectsNode(surface)) return "";
  return selection.toString();
}

/**
 * Follows one press on `surface`, from its `mousedown`. `copy`, once it is released, copies what
 * the press selected. A selection it only left in place (a press on a button) is not copied again:
 * that would overwrite what the button copied. It is ⌘C's copy, so it blinks the same way.
 */
export function watchSelection(surface: Element, selects: boolean) {
  let selected = selects;
  const onStart = () => {
    selected = true;
  };
  // A textarea's `selectstart` stays inside it, so its own offsets tell. The page's can't: a reply
  // being written moves them too.
  const area = surface instanceof HTMLTextAreaElement ? surface : null;
  const start = area?.selectionStart;
  const end = area?.selectionEnd;
  const onChange = () => {
    if (area && (area.selectionStart !== start || area.selectionEnd !== end)) selected = true;
  };
  document.addEventListener("selectstart", onStart);
  // Seen on the way too, so the same words selected again count.
  document.addEventListener("selectionchange", onChange);
  return {
    stop() {
      document.removeEventListener("selectstart", onStart);
      document.removeEventListener("selectionchange", onChange);
    },
    copy() {
      onChange();
      if (!selected || !isFeatureOn("copyOnSelect", useFeatures.getState().overrides)) return;
      // Never empties the clipboard.
      if (selectedText(surface).trim()) document.execCommand("copy");
    },
  };
}
