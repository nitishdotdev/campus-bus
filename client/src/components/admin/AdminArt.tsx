/**
 * Original vector artwork for the administrator area. Decorative: every piece is aria-hidden
 * and the surrounding text carries the meaning.
 */

export function AdminPortrait({ className, size = 150 }: { className?: string; size?: number }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 160 160" aria-hidden="true" focusable="false">
      <rect x="6" y="6" width="148" height="148" rx="18" className="art-backdrop" />
      {/* Body and shirt */}
      <path d="M26 158c4-30 22-44 54-44s50 14 54 44z" className="art-shirt" />
      <path d="M68 116l12 16 12-16" className="art-collar" />
      {/* Neck and head */}
      <rect x="66" y="98" width="28" height="20" className="art-skin" />
      <ellipse cx="80" cy="72" rx="34" ry="36" className="art-skin" />
      {/* Hair */}
      <path d="M46 66c-2-24 14-38 36-38s36 12 34 36c-6-10-16-16-34-16S52 56 46 66z" className="art-hair" />
      {/* Glasses */}
      <circle cx="66" cy="74" r="10" className="art-lens" />
      <circle cx="94" cy="74" r="10" className="art-lens" />
      <path d="M76 74h8" className="art-ink" />
      {/* Smile */}
      <path d="M70 90c6 5 14 5 20 0" className="art-ink" fill="none" />
      {/* Laptop */}
      <rect x="82" y="112" width="56" height="34" rx="4" className="art-laptop" />
      <rect x="86" y="116" width="48" height="24" rx="2" className="art-screen" />
      <rect x="74" y="144" width="72" height="6" rx="3" className="art-laptop" />
    </svg>
  );
}

export function CampusIllustration({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 320 180" aria-hidden="true" focusable="false">
      {/* Trees */}
      <ellipse cx="34" cy="98" rx="30" ry="34" className="art-leaf" />
      <rect x="30" y="126" width="8" height="30" className="art-trunk" />
      <ellipse cx="290" cy="92" rx="28" ry="32" className="art-leaf" />
      <rect x="286" y="118" width="8" height="34" className="art-trunk" />
      <ellipse cx="72" cy="128" rx="20" ry="22" className="art-leaf" />
      {/* Main building */}
      <rect x="96" y="60" width="150" height="110" rx="4" className="art-building" />
      <rect x="96" y="60" width="150" height="10" className="art-roof" />
      <rect x="150" y="34" width="42" height="36" className="art-building" />
      <rect x="150" y="34" width="42" height="8" className="art-roof" />
      <rect x="158" y="104" width="26" height="66" className="art-door" />
      {[112, 180, 216].map((x) => (
        <g key={x}>
          <rect x={x} y="84" width="22" height="20" className="art-window" />
          <path d={`M${x} 84h22`} className="art-ink" />
        </g>
      ))}
      <rect x="112" y="128" width="22" height="20" className="art-window" />
      <rect x="216" y="128" width="22" height="20" className="art-window" />
      {/* Flagpole and flag */}
      <path d="M171 34V8" className="art-ink" />
      <path d="M171 8h22l-5 6 5 6h-22" className="art-flag" />
      {/* Sign */}
      <rect x="156" y="46" width="30" height="10" rx="2" className="art-sign" />
    </svg>
  );
}

/** Green foliage that sits at the foot of the sidebar without overlapping navigation. */
export function SidebarFoliage({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 240 110" preserveAspectRatio="xMinYMax meet" aria-hidden="true" focusable="false">
      <path d="M0 110V70c12-26 36-36 58-26 8-22 36-30 54-14 14-18 42-16 52 6 18-8 40 0 46 18 12-8 24-4 30 6V110z" className="art-leaf" />
      <path d="M0 110V88c10-12 30-14 44-4 12-14 34-12 44 2 14-8 34-4 42 8 10-8 26-6 36 4 8-6 18-4 34 2v10z" className="art-leaf-dark" />
    </svg>
  );
}
