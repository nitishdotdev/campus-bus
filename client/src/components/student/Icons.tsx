/* Outlined icons share one stroke width so every tile and nav item matches. Decorative by default. */
const PATHS = {
  home: <path d="M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />,
  bus: (
    <>
      <rect x="4" y="3" width="16" height="14" rx="2" />
      <path d="M4 11h16M8 17v3M16 17v3" />
      <circle cx="8" cy="14" r="0.6" />
      <circle cx="16" cy="14" r="0.6" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <path d="M8.5 18H14a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h5.5" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  megaphone: <path d="M4 10v4h3l7 4V6L7 10H4zM17.5 8.5a5 5 0 0 1 0 7M20 6a8.5 8.5 0 0 1 0 12" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M2.8 12h2.4M18.8 12h2.4M4.9 19.1l1.7-1.7M17.4 6.6l1.7-1.7" />
    </>
  ),
  logout: <path d="M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5M10 8l-4 4 4 4M6 12h11" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />,
  zap: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  check: <path d="M5 12.5 10 17 19 7.5" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  target: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </>
  ),
  play: <path d="M8 5v14l11-7z" />,
  pause: <path d="M7 5h4v14H7zM13 5h4v14h-4z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" />,
  alert: <path d="M12 3 2.5 19.5h19L12 3zM12 10v4.5M12 17.2v.3" />,
  navigate: <path d="M12 3 5 20l7-4 7 4z" />,
  refresh: <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" />
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={className ? `nb-icon ${className}` : 'nb-icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.25}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name]}
    </svg>
  );
}

/** Yellow CampusBus vehicle used in the header logo and banner. */
export function BusLogo({ size = 34 }: { size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 40 40" className="nb-logo">
      <rect x="5" y="7" width="30" height="21" rx="5" fill="#FFDF00" stroke="#000" strokeWidth="3" />
      <rect x="9" y="12" width="22" height="7" rx="1.5" fill="#fff" stroke="#000" strokeWidth="2.5" />
      <circle cx="13" cy="30" r="3.5" fill="#000" />
      <circle cx="27" cy="30" r="3.5" fill="#000" />
    </svg>
  );
}

/** Student with a yellow backpack on a sky-blue tile (sidebar and header avatar). */
export function StudentPortrait({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 120 120" className={className}>
      <rect x="6" y="6" width="108" height="108" rx="14" fill="#87CEEB" stroke="#000" strokeWidth="4" />
      <rect x="28" y="62" width="64" height="48" rx="10" fill="#FFDF00" stroke="#000" strokeWidth="4" />
      <rect x="20" y="70" width="14" height="24" rx="5" fill="#FFDF00" stroke="#000" strokeWidth="3" />
      <rect x="46" y="58" width="28" height="22" fill="#fff" stroke="#000" strokeWidth="3" />
      <path d="M32 112V92M88 112V92" stroke="#000" strokeWidth="4" />
      <rect x="40" y="36" width="40" height="40" rx="18" fill="#FFE0B8" stroke="#000" strokeWidth="4" />
      <path d="M36 44c4-18 44-18 48 0-10-6-38-6-48 0z" fill="#000" />
      <circle cx="52" cy="58" r="2.5" fill="#000" />
      <circle cx="68" cy="58" r="2.5" fill="#000" />
      <path d="M53 68q7 6 14 0" fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round" />
      <rect x="32" y="22" width="56" height="10" rx="3" fill="#FFDF00" stroke="#000" strokeWidth="3" />
    </svg>
  );
}

/** Yellow bus, clouds and foliage for the welcome banner. Decorative. */
export function BannerArt() {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 260 110" className="nb-banner-art">
      <path d="M0 110V92c20-18 40-18 60 0 20-14 42-14 60 0 18-12 40-10 60 4 20-16 46-14 80 0v14z" fill="#B8F2A6" stroke="#000" strokeWidth="3" />
      <path d="M22 40a10 10 0 0 1 16-6 12 12 0 0 1 22 4 8 8 0 0 1 2 16H24a8 8 0 0 1-2-14z" fill="#fff" stroke="#000" strokeWidth="3" />
      <path d="M170 28a9 9 0 0 1 15-5 11 11 0 0 1 20 4 7 7 0 0 1 1 14h-34a7 7 0 0 1-2-13z" fill="#fff" stroke="#000" strokeWidth="3" />
      <rect x="92" y="46" width="150" height="50" rx="10" fill="#FFDF00" stroke="#000" strokeWidth="4" />
      <rect x="104" y="54" width="28" height="18" rx="2" fill="#fff" stroke="#000" strokeWidth="3" />
      <rect x="138" y="54" width="28" height="18" rx="2" fill="#fff" stroke="#000" strokeWidth="3" />
      <rect x="172" y="54" width="28" height="18" rx="2" fill="#fff" stroke="#000" strokeWidth="3" />
      <rect x="206" y="54" width="28" height="18" rx="2" fill="#fff" stroke="#000" strokeWidth="3" />
      <circle cx="122" cy="98" r="9" fill="#000" />
      <circle cx="210" cy="98" r="9" fill="#000" />
    </svg>
  );
}
