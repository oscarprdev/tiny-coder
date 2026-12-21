import type { SVGProps } from "react";

/** A simple Grok mark (a ring with a slash), drawn in the current text color. */
export function GrokIcon({ size = 14, ...props }: { size?: number } & Omit<SVGProps<SVGSVGElement>, "width" | "height">) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      aria-hidden
      {...props}
    >
      <circle cx={12} cy={12} r={8.5} />
      <path d="M7 17 17 7" />
    </svg>
  );
}
