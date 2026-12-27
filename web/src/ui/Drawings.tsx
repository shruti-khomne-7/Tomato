/** Small drawings of our own. Each is decoration beside a word that says the same. */

interface Size {
  size?: number;
}

export function Scooter({ size = 56 }: Size) {
  return (
    <svg viewBox="0 0 64 48" width={size} height={size * 0.75} aria-hidden="true">
      <rect x="3" y="10" width="19" height="17" rx="3" fill="var(--tomato)" />
      <path d="M8 16h9" stroke="var(--white)" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M10 36c0-7 5-9 12-9h10c4 0 5 4 5 9" fill="var(--ink)" />
      <path d="M37 36h8c1-10-1-19-5-24h6" stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M24 26c0-7 2-11 6-11s6 5 9 6" stroke="var(--ink-soft)" strokeWidth="6" strokeLinecap="round" fill="none" />
      <circle cx="30" cy="8" r="5.5" fill="var(--tomato-deep)" />
      <path d="M31 9h5" stroke="var(--card)" strokeWidth="2.5" strokeLinecap="round" />
      {[15, 50].map((x) => (
        <g key={x}>
          <circle cx={x} cy="38" r="7" fill="var(--ink)" />
          <circle cx={x} cy="38" r="2.5" fill="var(--line)" />
        </g>
      ))}
    </svg>
  );
}

export function Shop({ size = 40 }: Size) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <path d="M6 17h28v18H6z" fill="var(--white)" stroke="var(--ink)" strokeWidth="2" />
      <path d="M4 8h32l2 8c0 3-7 3-7 0 0 3-7 3-7 0 0 3-8 3-8 0 0 3-7 3-7 0 0 3-7 3-7 0Z" fill="var(--tomato)" />
      <path d="M22 24h7v11h-7z" fill="var(--ink)" />
      <path d="M10 24h8v6h-8z" fill="var(--line)" />
    </svg>
  );
}

export function House({ size = 40 }: Size) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <path d="M8 19v16h24V19" fill="var(--white)" stroke="var(--ink)" strokeWidth="2" />
      <path d="M3 21 20 6l17 15" fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17 25h7v10h-7z" fill="var(--leaf)" />
    </svg>
  );
}

export function Person({ size = 40 }: Size) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <path d="M6 36c1-9 6-13 14-13s13 4 14 13Z" fill="var(--tomato)" />
      <circle cx="20" cy="14" r="8" fill="#c98f6b" />
      <path d="M11 14c-1-9 5-11 10-11s9 4 8 10c-4 0-7-2-9-5-1 3-5 5-9 6Z" fill="var(--ink)" />
    </svg>
  );
}

export function Clipboard({ size = 40 }: Size) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <rect x="7" y="6" width="26" height="31" rx="3" fill="var(--white)" stroke="var(--ink)" strokeWidth="2" />
      <rect x="14" y="3" width="12" height="6" rx="2" fill="var(--ink)" />
      <path d="M12 30V20M20 30V14M28 30v-6" stroke="var(--tomato)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
