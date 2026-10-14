import { cn } from "cn";

// Gleiche Marke wie apps/web/src/app/icon.svg: "OF" mit Markenverlauf auf Fast-Schwarz.
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn("size-7 shrink-0", className)}>
      <defs>
        <linearGradient id="of-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FF7A5C" />
          <stop offset=".5" stopColor="#EFBB63" />
          <stop offset="1" stopColor="#2CCABB" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="#0B0C0E" />
      <text
        x="32"
        y="42"
        fontFamily="var(--font-geist-sans), system-ui, sans-serif"
        fontWeight="700"
        fontSize="28"
        textAnchor="middle"
        fill="url(#of-mark)"
      >
        OF
      </text>
    </svg>
  );
}
