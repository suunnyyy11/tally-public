import type { Mood } from "@/lib/money/mascot";

/**
 * Paisa, Tally's coin mascot. Flat SVG in --ink, --mute and --red only. Decorative: the text next to it
 * always says what the mood means, so screen readers skip it.
 */
export function Mascot({ mood = "happy", size = 64, className = "" }: { mood?: Mood; size?: number; className?: string }) {
  const rim = mood === "over" ? "var(--red)" : mood === "worried" ? "var(--mute)" : "var(--ink)";
  return (
    <svg
      className={`mascot mascot-${mood} ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="32" cy="32" r="28" fill="none" stroke={rim} strokeWidth="5" />
      <circle cx="32" cy="32" r="21" fill="none" stroke="var(--mute)" strokeWidth="1.5" strokeDasharray="2 3" />
      <g fill="var(--ink)">
        <circle cx="24.5" cy="30" r="2.8" />
        <circle cx="39.5" cy="30" r="2.8" />
      </g>
      <g fill="none" stroke="var(--ink)" strokeWidth="2.6" strokeLinecap="round">
        {mood === "happy" && <path d="M24 37 Q32 45 40 37" />}
        {mood === "worried" && (
          <>
            <path d="M20 21 Q24 19 28 21.5" />
            <path d="M44 21 Q40 19 36 21.5" />
            <path d="M25.5 41 L38.5 39" />
          </>
        )}
        {mood === "over" && (
          <>
            <path d="M20 23.5 L28 20" />
            <path d="M44 23.5 L36 20" />
            <path d="M24.5 43 Q32 36 39.5 43" />
          </>
        )}
      </g>
      {mood === "over" && <path d="M47 17 q3 5 0 7 q-3 -2 0 -7z" fill="var(--red)" />}
    </svg>
  );
}
