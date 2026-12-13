/** A small screen-printed bus for the boarding pass. Pure decoration. */
export function JourneyArt() {
  return (
    <svg className="nb-journey-art" viewBox="0 0 216 138" fill="none" stroke="#12120e" strokeWidth="3.4" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <circle cx="124" cy="66" r="57" fill="#fff6bd" stroke="none" />
      <path d="M9 117H203M154 127h28m-122 0h58" />
      <path d="M27 22v24M15 34h24m146-14v18m-9-9h18" />
      <g transform="rotate(-7 121 77)">
        <path fill="#12120e" d="M49 42h119q14 0 18 13l10 41q2 10-10 10H51Z" />
        <path fill="#ffda23" d="M43 96V46q0-9 9-9h109q13 0 16 12l11 41q2 10-8 10H49q-6 0-6-4Z" />
        <path d="M53 48h23v23H53zm31 0h23v23H84zm31 0h20v23h-20zm30 0h31l7 28h-38Z" fill="#9de0ff" />
        <path d="m152 65 9-10m-2 13 10-11M61 63l7-8" stroke="white" />
        <path d="M44 80h90v8H44Z" fill="#fd816b" />
        <path d="M149 87h17m-17 6h17M6 62h24M17 73h13M3 87h27" />
        <circle cx="178" cy="87" r="5" fill="white" />
        {[72, 149].map(x => <g key={x}><circle cx={x} cy="100" r="14" fill="#181815" /><circle cx={x} cy="100" r="7" fill="white" /></g>)}
      </g>
    </svg>
  );
}
