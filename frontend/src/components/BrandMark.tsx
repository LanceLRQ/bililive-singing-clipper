export function BrandMark() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="9" width="2.2" height="6" rx="1.1" fill="var(--faint)" />
      <rect x="6" y="6" width="2.2" height="12" rx="1.1" fill="var(--text)" />
      <rect x="10" y="3" width="2.2" height="18" rx="1.1" fill="var(--accent)" />
      <rect x="14" y="7" width="2.2" height="10" rx="1.1" fill="var(--text)" />
      <rect x="18" y="10" width="2.2" height="4" rx="1.1" fill="var(--faint)" />
      <line x1="21.5" y1="4" x2="21.5" y2="20" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
