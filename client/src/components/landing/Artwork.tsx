import type { ReactNode } from 'react';

const icons = {
  pin: <><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" fill="white" /></>,
  route: <><path d="M5 18c6 0 7-2 7-6s2-6 7-6" /><circle cx="5" cy="18" r="3.3" fill="#fff" /><circle cx="19" cy="6" r="3.3" fill="#fff" /></>,
  megaphone: <><path d="m4 10 6-1 9-5v15l-9-4-6 1c-2 0-2-6 0-6Z" fill="#ffdf00" /><path d="m6 16 3 5 3-1-2-5M5 10l1 5m15-5 2-1m-2 5 2 1" /></>,
  alert: <><path d="M7 17v-6a5 5 0 0 1 10 0v6l2 4H5Z" /><path d="M6 17h12M12 2v2M3 6l2 2m14 0 2-2" /></>,
  layers: <><path d="m2 8 10-5 10 5-10 5Z" fill="#b8f2a6" /><path d="m2 12 10 5 10-5M2 16l10 5 10-5" /></>,
  student: <><path d="m2 9 10-5 10 5-10 5Z" fill="#fffdf5" /><path d="M6 11v6c3 3 9 3 12 0v-6m4-2v7" /></>,
  driver: <><circle cx="12" cy="12" r="9" /><path d="M3 10h18M9 11l3 3 3-3m-3 3v7" /></>,
  admin: <><path d="m9 2-1 4-4-1-2 4 3 3-3 3 2 4 4-1 1 4h6l1-4 4 1 2-4-3-3 3-3-2-4-4 1-1-4Z" fill="currentColor" /><circle cx="12" cy="12" r="4" fill="#b8f2a6" stroke="none" /></>,
  bell: <><path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4Zm5 3a2 2 0 0 0 4 0" /><circle cx="18" cy="5" r="3" fill="#fa505a" /></>,
  profile: <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="9" r="3" fill="currentColor" /><path d="M5 18a7 7 0 0 1 14 0" fill="currentColor" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></>,
  bolt: <path d="m14 2-9 12h6l-1 8 9-13h-6Z" fill="currentColor" />,
  arrow: <path d="M3 12h17m-7-7 7 7-7 7" />,
  github: <><path d="M8 20c-3 1-4-1-5-2m11 4v-3a3 3 0 0 0-1-2c4 0 7-2 7-6a5 5 0 0 0-1-3c0-1 0-2-1-3-2 0-3 1-4 1h-4c-1 0-2-1-4-1-1 1-1 2-1 3a5 5 0 0 0-1 3c0 4 3 6 7 6a3 3 0 0 0-1 2v3" /></>,
  linkedin: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M8 11v6m0-10v.01M12 17v-6m0 2c1-3 5-2 5 1v3" /></>,
  instagram: <><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><path d="M17 7h.01" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>,
  play: <path d="m8 4 13 8-13 8Z" fill="currentColor" />,
  menu: <path d="M3 5h18M3 12h18M3 19h18" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof icons;

export function Icon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.35" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

export function BusMark({ front = false }: { front?: boolean }) {
  return front ? (
    <svg aria-hidden="true" viewBox="0 0 52 48" fill="none" stroke="#111" strokeWidth="4" strokeLinejoin="round">
      <path d="M10 17H4v9h6m32-9h6v9h-6" fill="#ffdf00" />
      <path d="M10 37v7h7v-7m18 0v7h7v-7" fill="#111" />
      <rect x="9" y="4" width="34" height="36" rx="6" fill="#ffdf00" />
      <path d="M13 13h26v13H13z" fill="#9cddfa" />
      <path d="M14 33h4m16 0h4" strokeLinecap="round" />
    </svg>
  ) : (
    <svg aria-hidden="true" viewBox="0 0 96 61" fill="none" stroke="#111" strokeWidth="5" strokeLinejoin="round">
      <path d="M7 9Q9 4 18 4h51q9 0 12 9l5 16 7 8v13H4V17z" fill="#ffdf00" />
      <path d="M12 12h13v16H12zm18 0h14v16H30zm19 0h14v16H49zm20 0h8l5 16H69z" fill="#111" stroke="none" />
      <path d="M84 37h8v6h-8z" fill="#fffdf5" strokeWidth="2" />
      <circle cx="24" cy="49" r="9" fill="#fffdf5" /><circle cx="74" cy="49" r="9" fill="#fffdf5" />
    </svg>
  );
}

export function Accent({ className }: { className?: string }) {
  return <svg aria-hidden="true" className={className} viewBox="0 0 58 51" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round"><path d="M8 35 3 23m18 0L24 4m12 26 17-11" /></svg>;
}

export function RolePortrait({ role }: { role: 'student' | 'driver' | 'admin' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 150 148" fill="none" stroke="#111" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round">
      {role === 'student' ? <>
        <path d="M10 148q0-56 35-58l49 3q28 4 31 55Z" fill="#ffdf00" />
        <path d="M24 148q1-42 18-51l15-2m58 53q-5-39-19-51" strokeWidth="8" />
        <path d="M55 90h29l9 58H50Z" fill="#434343" /><path d="m63 103 3 45" stroke="#fffdf5" />
      </> : role === 'driver' ? <>
        <path d="M13 148q0-50 45-58h31q36 9 40 58Z" fill="#fffdf5" />
        <path d="m50 90 20 16-12 14-12-23m39-7-15 16 12 11 12-21" fill="#fff" />
        <path d="m70 108 6 9-8 31H56l8-30Z" fill="#ffdf00" />
        <circle cx="90" cy="155" r="36" fill="#ffdf00" strokeWidth="7" /><path d="m60 136 30 19 29-20m-29 20v-26" strokeWidth="7" />
        <circle cx="90" cy="155" r="12" fill="#fffdf5" />
      </> : <>
        <path d="M8 148q2-47 43-58l35 3q33 8 39 55Z" fill="#ffdf00" />
        <path d="M24 140q5-15 24-13l9 9-9 9H25Z" fill="#fffdf5" />
      </>}
      <path d="M46 48q-12-1-11 12 0 10 10 10 6 26 29 27 24-1 30-26 11-2 11-12t-12-10l1-22-57-3Z" fill="#fffdf5" />
      <path d="M44 53q-10-6-4-24 8-18 36-18 25-2 30 16 4 15-3 24l-8-12-4-10q-12 14-35 11l-7 13Z" fill="#111" />
      {role === 'driver' && <>
        <path d="M33 30Q46 3 78 3q24 1 34 21l-9 14-58 1Z" fill="#ffdf00" />
        <path d="M47 34q30-15 57-1l7 8q-16 8-67 2Z" fill="#ffdf00" />
        <circle cx="79" cy="18" r="4" fill="#fffdf5" />
      </>}
      <path d="M59 59v2m25-2v2m-19 14q8 7 16 0" strokeWidth="4.5" />
      {role === 'admin' && <>
        <ellipse cx="56" cy="61" rx="13" ry="10" /><ellipse cx="87" cy="61" rx="13" ry="10" /><path d="M69 59h5" />
        <path d="M53 147l9-47h80l-12 47Z" fill="#b8b8b8" /><circle cx="96" cy="123" r="4" fill="#fff" stroke="none" />
      </>}
    </svg>
  );
}

function Foliage() {
  return <path d="M0 58V41q7-17 23-10C25 5 61 0 72 26q22-7 30 15v17Z" fill="#86d975" />;
}

export function CornerFoliage() {
  return <svg aria-hidden="true" viewBox="0 0 102 58" stroke="#111" strokeWidth="3"><Foliage /></svg>;
}

export function StreetBus() {
  return (
    <svg aria-hidden="true" viewBox="0 0 310 196" fill="none" stroke="#111" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
      <g transform="translate(218 140) scale(.88)"><Foliage /></g>
      <path d="m53 41-21-11m37-1L56 11m32 12-2-13" />
      <path d="M12 148 20 103q3-24 24-34l118-34q24-6 53 1 28 7 37 32l13 60 4 43-20 8H24q-20-2-12-31Z" fill="#ffdf00" />
      <path d="M25 105q8-21 23-24l112-31 26-4v50L25 135Zm170-60q36-3 48 23l12 31-60-5Z" fill="#89d3f1" />
      <path d="m52 80-1 47m27-54-1 45m25-51v44m25-51v43m29-51v45m-1 2v43h19V94m32-43 32 45" />
      <path d="m220 53-14 32 9 8 20-30" fill="#fff" stroke="none" />
      <path d="M192 115l22 2v14l-22-2Zm49 5 18 2v12l-18-2Zm-57 46h60l-10 13h-53Z" fill="#fffdf5" />
      <path d="M181 50v45m9-5 4 50m-178 23 7 1m4-16 4-1" />
      <ellipse cx="47" cy="171" rx="16" ry="21" fill="#111" /><ellipse cx="47" cy="171" rx="6.5" ry="11" fill="#fffdf5" stroke="none" />
      <ellipse cx="130" cy="165" rx="19" ry="25" fill="#111" /><ellipse cx="130" cy="165" rx="8" ry="13" fill="#fffdf5" stroke="none" />
      <text x="49" y="148" transform="rotate(-12 49 148)" fill="#111" stroke="none" fontFamily="system-ui, sans-serif" fontSize="15" fontWeight="900">CampusBus</text>
    </svg>
  );
}

export function CampusBuilding({ label = true }: { label?: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 300 171" fill="none" stroke="#111" strokeWidth="4.5" strokeLinejoin="round">
      <g transform="translate(0 44)"><Foliage /></g>
      <path d="M35 70h252v92H35Z" fill="#ffa4a4" /><path d="M29 69h262v13H29Z" fill="#fffdf5" />
      <path d="M48 94h15v26H48Zm27 0h14v26H75Zm166 0h15v26h-15Zm25 0h14v26h-14Z" fill="#87ceeb" />
      <path d="M96 51h132v108H96Z" fill="#ffd98a" />
      <path d="M90 54 163 14l73 40Z" fill="#ffd98a" /><path d="M80 50 163 5l83 45-7 7-76-39-76 39Z" fill="#fffdf5" />
      <path d="M101 54h20v101h-20Zm104 0h19v101h-19ZM90 151h147v12H90Z" fill="#fffdf5" />
      <path d="M147 150v-34a16 16 0 0 1 32 0v34Z" fill="#848484" />
      {label && <text x="163" y="79" textAnchor="middle" fill="#111" stroke="none" fontFamily="system-ui, sans-serif" fontSize="22" fontWeight="900">College</text>}
      <g transform="translate(22 119) scale(.8)"><Foliage /></g>
      <g transform="translate(217 109) scale(.87)"><Foliage /></g>
    </svg>
  );
}
