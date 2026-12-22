import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { type Toast, useToasts } from "../../store/toasts";

/** How far each toast behind the front one peeks out, and how much it shrinks. */
const PEEK = 10;
const SHRINK = 0.05;
/** Space between the toasts of an expanded stack. */
const GAP = 8;

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  // Mounted only while there is something to show, so an emptied stack forgets the hover.
  return toasts.length === 0 ? null : <ToastStack toasts={toasts} />;
}

/** The newest toast in front, the older ones tucked behind it until the pointer is over them. */
function ToastStack({ toasts }: { toasts: Toast[] }) {
  const pause = useToasts((s) => s.pause);
  const resume = useToasts((s) => s.resume);
  const [expanded, setExpanded] = useState(false);
  const [heights, setHeights] = useState<Record<number, number>>({});
  const measure = useCallback((id: number, height: number) => setHeights((all) => ({ ...all, [id]: height })), []);
  // The stack can empty under the pointer, with no pointer leave.
  useEffect(() => resume, [resume]);

  let front = 0;
  let depth = 0;
  let below = 0;
  // Newest first: a toast's place depends on the open ones in front of it. A closing toast does
  // not count, so it leaves from where it is while the others move to fill.
  const items = [...toasts]
    .reverse()
    .map((toast, i) => {
      const own = heights[toast.id];
      if (!toast.closing) front ||= own ?? 0;
      const tucked = !expanded && depth > 0;
      const lift = expanded ? below + GAP * depth : PEEK * depth;
      const scale = expanded ? 1 : 1 - SHRINK * depth;
      if (!toast.closing) {
        depth += 1;
        below += own ?? 0;
      }
      return (
        <ToastItem
          key={toast.id}
          toast={toast}
          tucked={tucked}
          height={tucked ? front : own}
          transform={`translateY(${-lift}px) scale(${scale})`}
          layer={toasts.length - i}
          onMeasure={measure}
        />
      );
    })
    .reverse();
  const behind = Math.max(depth - 1, 0);

  return (
    <div
      className="toasts"
      role="status"
      aria-live="polite"
      style={{ height: expanded ? below + GAP * behind : front + PEEK * behind }}
      onPointerEnter={() => {
        setExpanded(true);
        pause();
      }}
      onPointerLeave={() => {
        setExpanded(false);
        resume();
      }}
    >
      {items}
    </div>
  );
}

interface ToastItemProps {
  toast: Toast;
  /** Behind the front toast: clipped to its height, content hidden. */
  tucked: boolean;
  /** Undefined until measured. */
  height: number | undefined;
  transform: string;
  layer: number;
  onMeasure: (id: number, height: number) => void;
}

function ToastItem({ toast, tucked, height, transform, layer, onMeasure }: ToastItemProps) {
  const dismiss = useToasts((s) => s.dismiss);
  const body = useRef<HTMLDivElement>(null);

  // The natural height, so `height` has two lengths to move between: the content plus the border.
  useLayoutEffect(() => {
    const content = body.current;
    const box = content?.parentElement;
    if (content && box) onMeasure(toast.id, content.offsetHeight + box.offsetHeight - box.clientHeight);
  }, [toast.id, onMeasure]);

  return (
    <div
      className={`toast${tucked ? " is-tucked" : ""}${toast.closing ? " is-closing" : ""}`}
      style={{ height, transform, zIndex: layer }}
    >
      <div ref={body} className="toast-body">
        <div className="toast-text">
          {toast.message}
          {toast.detail && <span className="toast-detail">{toast.detail}</span>}
        </div>
        <button type="button" aria-label="Dismiss" onClick={() => dismiss(toast.id)}>
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
