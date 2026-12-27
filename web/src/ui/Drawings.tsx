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

export type Dish = 'dosa' | 'idli' | 'rice' | 'vada' | 'coffee' | 'jamun';

const leaf = <ellipse cx="60" cy="62" rx="52" ry="34" fill="#4c8a4a" transform="rotate(-8 60 62)" />;
const plate = (
  <>
    <circle cx="60" cy="60" r="50" fill="#fffdf8" />
    <circle cx="60" cy="60" r="50" fill="none" stroke="var(--line)" strokeWidth="2" />
    <circle cx="60" cy="60" r="39" fill="none" stroke="var(--line)" strokeWidth="1.5" />
  </>
);
const chutney = (x: number, y: number, fill: string) => (
  <>
    <circle cx={x} cy={y} r="12" fill="#cfc6b8" />
    <circle cx={x} cy={y} r="9" fill={fill} />
  </>
);

const DISHES: Record<Dish, React.ReactNode> = {
  dosa: (
    <>
      {leaf}
      <path d="M10 60c4-14 88-30 100-18 6 8 2 16-6 20-24 12-70 22-86 16-8-4-10-10-8-18Z" fill="#dd9a3c" />
      <path d="M16 62c22 0 66-10 88-22" stroke="#b36f1e" strokeWidth="3" fill="none" strokeLinecap="round" />
      <path d="M30 52l8 18M52 47l8 18M74 42l8 17" stroke="#efbb68" strokeWidth="3" strokeLinecap="round" />
      {chutney(42, 88, '#eef0dc')}
      {chutney(72, 84, '#c8502d')}
    </>
  ),
  idli: (
    <>
      {plate}
      {[[45, 44], [76, 48], [52, 74]].map(([x, y]) => (
        <g key={x}>
          <ellipse cx={x} cy={(y ?? 0) + 4} rx="17" ry="14" fill="#ddd6c6" />
          <ellipse cx={x} cy={y} rx="17" ry="13" fill="#fbf8ee" stroke="#e4dcc9" strokeWidth="1.5" />
        </g>
      ))}
      {chutney(83, 80, '#c9772a')}
    </>
  ),
  rice: (
    <>
      <circle cx="60" cy="60" r="48" fill="#8f7a66" />
      <circle cx="60" cy="60" r="42" fill="#d9573a" />
      <path d="M30 52c6-14 20-22 34-20 16 2 26 14 26 28-8 18-20 26-34 26S28 72 30 52Z" fill="#e8744f" />
      {[[44, 50], [58, 44], [72, 52], [50, 66], [66, 68], [80, 66], [58, 57]].map(([x, y]) => (
        <path key={`${x}`} d={`M${x} ${y}l6 -3`} stroke="#fbd9b8" strokeWidth="3.5" strokeLinecap="round" />
      ))}
      <path d="M52 34c6-8 14-6 18-2-4 6-12 8-18 2Z" fill="#3f8a45" />
      <path d="M66 84c6-6 12-4 16 0-4 5-12 5-16 0Z" fill="#3f8a45" />
    </>
  ),
  vada: (
    <>
      {plate}
      {[[44, 50], [76, 54], [56, 80]].map(([x, y]) => (
        <g key={x}>
          <circle cx={x} cy={y} r="17" fill="#b9742b" />
          <circle cx={x} cy={y} r="14" fill="#cf8c3d" />
          <circle cx={x} cy={y} r="5" fill="#fffdf8" />
        </g>
      ))}
      {chutney(84, 84, '#eef0dc')}
    </>
  ),
  coffee: (
    <>
      <ellipse cx="60" cy="92" rx="40" ry="12" fill="#b9b4ad" />
      <ellipse cx="60" cy="89" rx="40" ry="12" fill="#d8d4cd" />
      <path d="M36 30h48l-6 56c0 6-36 6-36 0Z" fill="#c4bfb8" />
      <path d="M42 30h8l3 58h-6Z" fill="#e6e3de" />
      <ellipse cx="60" cy="30" rx="26" ry="9" fill="#a9a39b" />
      <ellipse cx="60" cy="30" rx="22" ry="7" fill="#9a5f33" />
      <ellipse cx="56" cy="29" rx="11" ry="3.5" fill="#d9b48c" />
    </>
  ),
  jamun: (
    <>
      <circle cx="60" cy="60" r="46" fill="#cfc6b8" />
      <circle cx="60" cy="60" r="40" fill="#e0a64e" />
      {[[46, 50], [73, 50], [60, 74]].map(([x, y]) => (
        <g key={x}>
          <circle cx={x} cy={y} r="15" fill="#6d2f16" />
          <path d={`M${(x ?? 0) - 7} ${(y ?? 0) - 4}c2-5 6-6 9-6`} stroke="#b3683f" strokeWidth="3" strokeLinecap="round" fill="none" />
        </g>
      ))}
      <path d="M58 58l5 3M80 72l5 1M40 72l4 3" stroke="#6f9a4b" strokeWidth="3" strokeLinecap="round" />
    </>
  ),
};

export function DishArt({ dish, size = 112 }: { dish: Dish; size?: number }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden="true">
      {DISHES[dish]}
    </svg>
  );
}
