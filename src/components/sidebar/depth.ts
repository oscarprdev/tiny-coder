import type { CSSProperties } from "react";

/** Nesting level of a sidebar row; `.thread-row` turns it into left padding. */
export const depthStyle = (depth: number) => ({ "--depth": depth }) as CSSProperties;
