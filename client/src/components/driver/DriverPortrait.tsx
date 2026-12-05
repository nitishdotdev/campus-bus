/** Original vector illustration of a driver in a yellow cap, holding a wheel. Decorative. */
export function DriverPortrait({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <rect x="4" y="4" width="112" height="112" rx="14" fill="#87CEEB" stroke="#000" strokeWidth="4" />
      <path d="M22 118c2-22 18-30 38-30s36 8 38 30z" fill="#FFDF00" stroke="#000" strokeWidth="4" strokeLinejoin="round" />
      <circle cx="60" cy="52" r="20" fill="#FFE0BD" stroke="#000" strokeWidth="4" />
      <path d="M38 46c0-14 10-22 22-22s22 8 22 22c-6-4-14-6-22-6s-16 2-22 6z" fill="#FFDF00" stroke="#000" strokeWidth="4" strokeLinejoin="round" />
      <rect x="34" y="36" width="52" height="7" rx="2" fill="#FFDF00" stroke="#000" strokeWidth="4" />
      <circle cx="53" cy="54" r="2.5" fill="#000" />
      <circle cx="67" cy="54" r="2.5" fill="#000" />
      <path d="M53 62c4 4 10 4 14 0" fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round" />
      <circle cx="60" cy="92" r="16" fill="none" stroke="#000" strokeWidth="5" />
      <path d="M44 92h32M60 76v32" stroke="#000" strokeWidth="3" />
    </svg>
  );
}
