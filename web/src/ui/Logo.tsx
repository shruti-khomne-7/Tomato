/** Our tomato: a little lopsided, with its leaves on. */
export function Tomato({ size = 32 }: { size?: number }) {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
      <path
        d="M24 14C12 8 3 16 4 28c1 10 10 16 20 16s19-6 20-16C45 16 36 8 24 14Z"
        fill="var(--tomato)"
      />
      <path d="M10 27c0-5 3-8 6-9" stroke="#f0937f" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <path
        d="M24 15c-5 0-9 1-12 5 4 0 6 0 8 4 1-3 3-4 4-4s3 1 4 4c2-4 4-4 8-4-3-4-7-5-12-5Z"
        fill="var(--leaf)"
      />
      <path d="M24 16c0-5 2-9 6-12" stroke="var(--leaf)" strokeWidth="3.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}
