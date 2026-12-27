export type Dish =
  | 'dosa'
  | 'idli'
  | 'rice'
  | 'vada'
  | 'coffee'
  | 'jamun'
  | 'paneer'
  | 'chicken'
  | 'dal'
  | 'biryani'
  | 'naan'
  | 'lassi'
  | 'fish'
  | 'prawns'
  | 'egg'
  | 'stew'
  | 'appam'
  | 'payasam';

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
  paneer: (
    <>
      <rect x="10" y="28" width="100" height="66" rx="10" fill="#5a4a42" />
      <rect x="16" y="34" width="88" height="54" rx="6" fill="#6d5b51" />
      {[46, 74].map((y) => (
        <g key={y}>
          <path d={`M8 ${y}h104`} stroke="#c9c2b8" strokeWidth="3" strokeLinecap="round" />
          {[24, 48, 72, 96].map((x, index) => (
            <g key={x}>
              <rect x={x - 10} y={y - 10} width="20" height="20" rx="3" fill="#f1dcae" />
              <path d={`M${x - 8} ${y - 4}l16 -3M${x - 8} ${y + 5}l16 -3`} stroke="#b9682a" strokeWidth="3" strokeLinecap="round" />
              {index < 3 && <rect x={x + 9.5} y={y - 9} width="6" height="18" rx="2" fill={index === 1 ? '#c8402d' : '#5d9447'} />}
            </g>
          ))}
        </g>
      ))}
      <path d="M50 58c4-6 12-6 14 0-4 5-11 5-14 0Z" fill="#4f9150" />
    </>
  ),
  chicken: (
    <>
      {plate}
      {[[42, 44, -18], [70, 38, 12], [84, 62, 40], [56, 64, -8], [36, 74, 25], [70, 84, -20]].map(([x, y, turn]) => (
        <g key={x} transform={`rotate(${turn ?? 0} ${x ?? 0} ${y ?? 0})`}>
          <rect x={(x ?? 0) - 14} y={(y ?? 0) - 10} width="28" height="20" rx="8" fill="#c65a26" />
          <path d={`M${(x ?? 0) - 9} ${(y ?? 0) - 3}h16M${(x ?? 0) - 7} ${(y ?? 0) + 4}h13`} stroke="#6b2a12" strokeWidth="2.5" strokeLinecap="round" />
        </g>
      ))}
      <path d="M88 84a12 12 0 0 1-18 14Z" fill="#cfe08a" stroke="#7fa23b" strokeWidth="2.5" />
      <path d="M26 54c-4 4-5 9-3 14M31 50c-5 5-7 13-4 20" stroke="#b578a6" strokeWidth="2.5" fill="none" strokeLinecap="round" />
    </>
  ),
  dal: (
    <>
      <path d="M8 56h10M102 56h10" stroke="#9a5a2c" strokeWidth="7" strokeLinecap="round" />
      <circle cx="60" cy="60" r="46" fill="#a8652f" />
      <circle cx="60" cy="60" r="39" fill="#5b2f22" />
      <circle cx="60" cy="60" r="35" fill="#74392a" />
      {[[42, 50], [54, 42], [70, 46], [80, 60], [44, 72], [60, 80], [74, 76], [36, 60], [66, 62]].map(([x, y]) => (
        <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="4.5" ry="3" fill="#4a231a" transform={`rotate(${(x ?? 0) * 7} ${x} ${y})`} />
      ))}
      <path d="M40 58c8-12 26-14 34-4s-4 20-14 16-6-12 2-12" stroke="#f6ead3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M72 38c5-5 11-4 13 0-3 4-9 5-13 0Z" fill="#4f9150" />
    </>
  ),
  biryani: (
    <>
      <path d="M12 58h96c0 26-18 44-48 44S12 84 12 58Z" fill="#b5713b" />
      <path d="M12 58h96c0 4 0 7-1 10H13c-1-3-1-6-1-10Z" fill="#8f5527" />
      <path d="M14 58c4-22 22-34 46-34s42 12 46 34Z" fill="#f3e2b4" />
      {[[30, 48, 20], [42, 36, -30], [56, 30, 15], [70, 36, -20], [84, 44, 30], [62, 46, -10], [48, 52, 25], [76, 53, -25], [92, 53, 10]].map(([x, y, turn], index) => (
        <rect key={x} x={(x ?? 0) - 6} y={(y ?? 0) - 1.6} width="12" height="3.2" rx="1.6" fill={index % 3 === 0 ? '#e09a2f' : '#fffaf0'} transform={`rotate(${turn ?? 0} ${x ?? 0} ${y ?? 0})`} />
      ))}
      <path d="M34 57c0-9 7-14 15-13 6 1 9 6 8 13Z" fill="#b65a2a" />
      <path d="M66 58c1-8 8-11 14-9s8 6 7 9Z" fill="#a34c22" />
      <path d="M52 27c3-7 11-8 15-3-4 6-10 7-15 3Z" fill="#4f9150" />
      <path d="M38 42c3-4 7-4 10-1M72 42c3-4 8-3 10 0" stroke="#7b3a1a" strokeWidth="2.5" fill="none" strokeLinecap="round" />
    </>
  ),
  naan: (
    <>
      <ellipse cx="60" cy="68" rx="52" ry="34" fill="#d9cdbb" />
      <path d="M16 62c0-20 24-36 50-36 24 0 42 12 42 28 0 22-26 38-52 38-24 0-40-12-40-30Z" fill="#e9c583" />
      <path d="M22 60c0-16 20-28 42-28 20 0 36 9 36 22" stroke="#f7e0ae" strokeWidth="4" fill="none" strokeLinecap="round" />
      {[[42, 50, 7], [66, 44, 9], [86, 56, 6], [56, 68, 8], [78, 74, 7], [36, 70, 5]].map(([x, y, r]) => (
        <ellipse key={x} cx={x} cy={y} rx={r} ry={(r ?? 0) * 0.7} fill="#b9762f" opacity="0.75" />
      ))}
      <path d="M50 57l5 3M70 58l5 2M62 80l5-2M46 64l4 2" stroke="#4f9150" strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  lassi: (
    <>
      <ellipse cx="60" cy="104" rx="26" ry="6" fill="#d6cbbb" />
      <path d="M36 28h48l-7 72c-1 5-33 5-34 0Z" fill="#fdf6e6" />
      <path d="M38 38h44l-6 60c-1 4-31 4-32 0Z" fill="#f2b13c" />
      <path d="M38 38h44l-1 9c-10 5-16-4-24 0s-12 3-18 0Z" fill="#fbe3a6" />
      <path d="M45 52l3 42" stroke="#fbd07a" strokeWidth="4" strokeLinecap="round" />
      <path d="M66 36l12-26" stroke="#c8402d" strokeWidth="5" strokeLinecap="round" />
      <path d="M48 36c3-7 10-7 13-2-4 5-9 6-13 2Z" fill="#4f9150" />
    </>
  ),
  fish: (
    <>
      <circle cx="60" cy="60" r="48" fill="#4f6f78" />
      <circle cx="60" cy="60" r="42" fill="#eab65a" />
      <path d="M24 60c8-12 20-12 28-6s22 8 40-2" stroke="#f6d694" strokeWidth="5" fill="none" strokeLinecap="round" />
      <path d="M30 66c10-18 40-22 58-6-16 18-46 22-58 6Z" fill="#a9b8b9" />
      <path d="M86 60l14-12c1 8 1 16 0 24Z" fill="#8fa1a4" />
      <path d="M46 56l5 18M58 53l5 22M70 54l4 18" stroke="#7d9195" strokeWidth="3" strokeLinecap="round" />
      <circle cx="39" cy="62" r="2.6" fill="#2b2523" />
      <path d="M48 36c4-8 13-8 17-2-5 6-12 7-17 2ZM66 88c4-6 12-6 15-1-4 5-10 6-15 1Z" fill="#3f8a45" />
      <path d="M78 38l10 6" stroke="#c8402d" strokeWidth="5" strokeLinecap="round" />
    </>
  ),
  prawns: (
    <>
      <ellipse cx="60" cy="62" rx="52" ry="34" fill="#4c8a4a" transform="rotate(8 60 62)" />
      {[[38, 52, 0], [72, 44, 40], [58, 76, -30], [88, 68, 80]].map(([x, y, turn]) => (
        <g key={x} transform={`rotate(${turn ?? 0} ${x ?? 0} ${y ?? 0})`}>
          <path d={`M${(x ?? 0) - 12} ${(y ?? 0) + 8}c-6-14 6-24 18-19 9 4 10 15 3 20`} stroke="#df6a3a" strokeWidth="9" fill="none" strokeLinecap="round" />
          <path d={`M${(x ?? 0) - 9} ${(y ?? 0) - 3}l6 4M${(x ?? 0) - 1} ${(y ?? 0) - 10}l3 7M${(x ?? 0) + 9} ${(y ?? 0) - 8}l-3 6`} stroke="#f6b48b" strokeWidth="2.5" strokeLinecap="round" />
          <path d={`M${(x ?? 0) + 9} ${(y ?? 0) + 9}l-6 7M${(x ?? 0) + 9} ${(y ?? 0) + 9}l3 8`} stroke="#c24a22" strokeWidth="3.5" strokeLinecap="round" />
        </g>
      ))}
      <path d="M46 34c5-5 12-3 14 2-5 4-11 3-14-2ZM80 86c5-4 11-2 13 2-5 4-10 3-13-2Z" fill="#7fb35f" />
      <circle cx="30" cy="74" r="2.4" fill="#2b2523" />
      <circle cx="66" cy="60" r="2.4" fill="#2b2523" />
      <circle cx="52" cy="60" r="2.4" fill="#2b2523" />
    </>
  ),
  egg: (
    <>
      {plate}
      <path d="M28 60c0-18 16-30 34-28s32 14 30 32-18 26-36 24-28-12-28-28Z" fill="#8a3b1d" />
      <path d="M36 74c6 6 14 8 22 6M74 42c6 4 9 10 8 16" stroke="#b9602f" strokeWidth="4" fill="none" strokeLinecap="round" />
      {[[48, 54, -20], [72, 66, 25]].map(([x, y, turn]) => (
        <g key={x} transform={`rotate(${turn ?? 0} ${x ?? 0} ${y ?? 0})`}>
          <ellipse cx={x} cy={y} rx="15" ry="19" fill="#fffdf6" />
          <circle cx={x} cy={(y ?? 0) + 2} r="8.5" fill="#f0ab2e" />
          <circle cx={(x ?? 0) - 2.5} cy={y} r="2.6" fill="#f9d27e" />
        </g>
      ))}
      <path d="M58 32c4-6 11-5 13 0-4 4-10 5-13 0Z" fill="#3f8a45" />
    </>
  ),
  stew: (
    <>
      <circle cx="60" cy="60" r="48" fill="#a76b43" />
      <circle cx="60" cy="60" r="41" fill="#f7efd6" />
      {[[42, 48], [74, 74], [80, 46]].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="9" fill="#e98436" stroke="#f3a86a" strokeWidth="3" />
      ))}
      <rect x="50" y="58" width="19" height="17" rx="5" fill="#eccf86" transform="rotate(18 59 66)" />
      <rect x="56" y="36" width="16" height="14" rx="5" fill="#eccf86" transform="rotate(-14 64 43)" />
      <path d="M34 66l14 10M46 88l15-4M88 58l-3 14" stroke="#5d9447" strokeWidth="6" strokeLinecap="round" />
      {[[60, 54], [40, 80], [68, 88]].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="3.4" fill="#79b05c" />
      ))}
      <path d="M50 30c4-6 10-6 13-1-4 5-9 5-13 1Z" fill="#3f8a45" />
    </>
  ),
  appam: (
    <>
      <ellipse cx="60" cy="72" rx="52" ry="30" fill="#c9b79c" />
      {[[68, 66], [52, 54]].map(([x, y]) => (
        <g key={x}>
          <path d={`M${(x ?? 0) - 42} ${y}c2-12 8-10 12-17s10-4 16-8 14 0 20-1 10 6 17 8 8 9 14 13-2 12-2 18-10 8-15 13-14 2-22 4-14-4-21-4-10-7-15-11-5-9-4-15Z`} fill="#f2dfb8" />
          <ellipse cx={(x ?? 0) - 1} cy={(y ?? 0) + 1} rx="24" ry="15" fill="#fffdf4" />
          <path d={`M${(x ?? 0) - 34} ${(y ?? 0) + 2}l4-2M${(x ?? 0) + 30} ${(y ?? 0) - 6}l4 1M${(x ?? 0) - 6} ${(y ?? 0) - 22}l4 2M${(x ?? 0) + 14} ${(y ?? 0) + 22}l4-1`} stroke="#c98f3f" strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
    </>
  ),
  payasam: (
    <>
      <path d="M20 50h80c0 28-14 46-40 46S20 78 20 50Z" fill="#6b9aa0" />
      <path d="M46 94h28l4 8H42Z" fill="#527f86" />
      <ellipse cx="60" cy="50" rx="40" ry="16" fill="#4f7c83" />
      <ellipse cx="60" cy="50" rx="35" ry="12.5" fill="#f3dfb7" />
      <path d="M36 50c6-5 10 4 16 0s9 4 15 0 9 4 14-1M44 56c5-3 9 2 14 0s9 2 13-1" stroke="#fff8e8" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      <path d="M46 44c1-5 8-6 9-1-2 1-3 2-3 4-3 0-5-1-6-3ZM70 50c1-5 8-6 9-1-2 1-3 2-3 4-3 0-5-1-6-3Z" fill="#c98a3c" />
      <circle cx="60" cy="54" r="3.4" fill="#7a3f22" />
      <circle cx="80" cy="45" r="3" fill="#7a3f22" />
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

/** The mark on Indian food: a dot in a square for vegetarian, a triangle for the rest. */
export function VegMark({ isVeg }: { isVeg: boolean }) {
  return (
    <svg viewBox="0 0 20 20" width={18} height={18} role="img" aria-label={isVeg ? 'Vegetarian' : 'Not vegetarian'}>
      <rect x="1.25" y="1.25" width="17.5" height="17.5" rx="2" fill="var(--white)" stroke={isVeg ? 'var(--leaf)' : 'var(--meat)'} strokeWidth="2.5" />
      {isVeg ? <circle cx="10" cy="10" r="4.5" fill="var(--leaf)" /> : <path d="M10 4.8 15.4 14.6H4.6Z" fill="var(--meat)" />}
    </svg>
  );
}
