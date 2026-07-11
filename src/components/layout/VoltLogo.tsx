import Link from "next/link";

function Mark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id="vg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#a78bfa" />
          <stop offset="100%" stopColor="#22d3ee" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#vg)" />
      <path
        d="M10 18 L16 6 L18 14 H23 L15 28 L14 18 Z"
        fill="#0a0a0a"
        fillOpacity="0.9"
      />
    </svg>
  );
}

export function VoltLogo({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const text =
    size === "lg" ? "text-2xl" : size === "sm" ? "text-base" : "text-lg";
  const mark =
    size === "lg" ? "h-9 w-9" : size === "sm" ? "h-5 w-5" : "h-7 w-7";

  return (
    <Link href="/" className={`flex items-center gap-2 font-bold tracking-tight ${text}`}>
      <Mark className={mark} />
      <span className="leading-none">
        <span className="bg-gradient-to-r from-violet-300 to-cyan-300 bg-clip-text text-transparent">
          VOLT
        </span>
      </span>
    </Link>
  );
}

// Back-compat export for existing imports
export { VoltLogo as PumpLogo };
