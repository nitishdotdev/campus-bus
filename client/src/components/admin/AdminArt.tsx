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
