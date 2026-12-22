import { useCallback, useState } from "react";

/** How many lines show while folded; `.expandable` in app.css has the same number. */
const LINES = 5;

/** Text that folds to its first lines, with "Show more" only when there is more to read. */
export function ExpandableText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(0);
  const [limit, setLimit] = useState(0);
  const expandable = height > limit + 1;

  // Measured as soon as it is attached, so the fade and the button are there on the first paint.
  const measure = useCallback((node: HTMLDivElement) => {
    const read = () => {
      setHeight(node.offsetHeight);
      setLimit(LINES * parseFloat(getComputedStyle(node).lineHeight));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div
        className={`expandable${expandable ? " is-expandable" : ""}${open ? " is-open" : ""}`}
        style={open ? { maxHeight: height } : undefined}
      >
        <div ref={measure}>{text}</div>
      </div>
      {expandable && (
        <button type="button" className="expandable-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}
