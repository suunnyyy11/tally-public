/** Tally's mark: a T with a red bar across the stem, read as a currency sign. */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="20 20 60 68" aria-hidden="true" focusable="false">
      <g fill="none" strokeWidth="10" strokeLinecap="round">
        <path d="M24 26 L76 26" stroke="currentColor" />
        <path d="M50 26 L50 82" stroke="currentColor" />
        <path d="M32 56 L68 56" stroke="var(--red)" />
      </g>
    </svg>
  );
}
