import { type RefObject, useEffect } from "react";

/** How far outside the element the pointer still moves its light, in px. */
const NEAR = 80;

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/**
 * Has the light of a `.gem-border` follow the pointer over the element and near it. From outside, it
 * sits at the closest point of the border. Once the pointer is far, it stays where it was.
 * Only the position is set here, by hand and in % so it holds when the element resizes; the rest is CSS.
 */
export function useGemLight(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const follow = (e: PointerEvent) => {
      const element = ref.current;
      if (!element) return;
      const { left, top, width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const x = clamp(e.clientX - left, width);
      const y = clamp(e.clientY - top, height);
      if (Math.hypot(e.clientX - left - x, e.clientY - top - y) > NEAR) return;
      element.dataset.lit = "";
      element.style.setProperty("--gem-x", `${(x / width) * 100}%`);
      element.style.setProperty("--gem-y", `${(y / height) * 100}%`);
    };
    window.addEventListener("pointermove", follow, { passive: true });
    return () => window.removeEventListener("pointermove", follow);
  }, [ref]);
}
