import { Wordmark } from './Wordmark';
import { CampusBusLogo } from '../brand/CampusBusLogo';
import { useState } from 'react';
import { Accent, BusMark, CampusBuilding, Icon, type IconName } from './Artwork';

const demoStops = [
  { x: 148, y: 142, next: 'Library', eta: '4 min' },
  { x: 224, y: 126, next: 'Main Gate', eta: '2 min' },
  { x: 265, y: 86, next: 'Workshop', eta: '3 min' },
] as const;

const sidebar = [
  ['pin', 'Tracking'], ['route', 'Routes'], ['megaphone', 'Announcements'], ['alert', 'Alerts'], ['layers', 'Dashboard'],
] as const;

const dashboardRoles: { icon: IconName; name: string; description: string; color: string }[] = [
  { icon: 'student', name: 'Student', description: 'Track buses, view ETA, get updates', color: 'blue' },
  { icon: 'driver', name: 'Driver', description: 'Manage trips, update status', color: 'pink' },
  { icon: 'admin', name: 'Admin', description: 'Live fleet view, manage routes', color: 'green' },
];

function CampusMap({ stop, zoom }: { stop: (typeof demoStops)[number]; zoom: number }) {
  return (
    <svg className="lp-map-art" aria-hidden="true" viewBox={zoom === 0 ? '0 0 350 254' : '65 12 260 205'} preserveAspectRatio="xMidYMid slice">
      <path fill="#e4e3de" d="M0 0h350v254H0z" />
      <path fill="#a9df9e" d="M0 0h128l34 45-48 61L0 71zm0 204 70-53 28 45-18 58H0zm199-14 67-25 31-45 53 32v102H186z" />
      <path fill="#c8e3b6" d="m185 27 33 14-21 25-28-9zM113 119l-18 38 18 29 31-45zm156-33 40 17-15 26-43-14z" />
      <g fill="#cfd2d1">
        <path d="m15 94 17 1 1 26H14zm24 5 13 5-1 35H38zm19 7 20 8-9 23-12-1zm45 98 30-22 16 24-25 22zm37-31 14-12 14 15-13 16zm38-77 26 11-12 22-26-12zm53-25 20 11-10 15-21-10zm45-56 17 3-3 22-19 3zm38-2 28 6 3 19-31-1zm-3 64 30-13 5 24-19 10z" />
      </g>
      <g fill="none" stroke="#fffdf5" strokeLinecap="round">
        <path strokeWidth="9" d="M124-7 178 45l102 52 80 27M-6 71l118 40 47 35 26 29 115 64M178 45l-45 61L87 177l-59 76M325-8l-11 58-18 32-31 82-78 25-19 72M-9 171l47-23 39-12 42-31M58 89l-3 60m177-102 51-49" />
        <path strokeWidth="4" d="m7 76 3 50 24 21m98-37 37-55 51-49m-81 163-16 51 51 22m125-72 48 33m-91-41 8 50m-56-87 26 12" />
      </g>
      <text x="23" y="31" fontSize="18" fontWeight="900">Your<tspan x="23" dy="18">Campus</tspan></text>
      <svg x="220" y="172" width="92" height="58"><CampusBuilding label={false} /></svg>
      <path d="m23 207 29-33 20-7 40 18 24-35 17-8 44-5 27-11 29-7 8-17 4-16 3-20 30-18 7-15" fill="none" stroke="#0749ff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <g fill="#fff" stroke="#0749ff" strokeWidth="4">
        <circle cx="23" cy="207" r="7" /><circle cx="72" cy="167" r="7" /><circle cx="224" cy="126" r="7" /><circle cx="265" cy="86" r="7" />
      </g>
      <path d="M317 30q0 10-12 23-12-13-12-23a12 12 0 0 1 24 0Z" fill="#fc5565" stroke="#111" strokeWidth="3.5" />
      <circle cx="305" cy="30" r="5" fill="#fff" />
      <g transform={`translate(${stop.x}, ${stop.y})`}>
        <path d="M-29-66h56a6 6 0 0 1 6 6v19a6 6 0 0 1-6 6H7l-7 8-7-8h-22a6 6 0 0 1-6-6v-19a6 6 0 0 1 6-6Z" fill="white" stroke="#111" strokeWidth="3.5" />
        <text y="-46" textAnchor="middle" fontSize="14" fontWeight="900">Bus 02</text>
        <svg x="-36" y="-23" width="74" height="47"><BusMark /></svg>
      </g>
    </svg>
  );
}

export function TrackingPreview() {
  const [step, setStep] = useState(0);
  const [zoom, setZoom] = useState(0);
  const stop = demoStops[step] ?? demoStops[0];

  return (
    <section id="tracking" tabIndex={-1} className="lp-preview" aria-labelledby="tracking-title">
      <Accent className="lp-preview-accent" />
      <div className="lp-preview-frame">
        <div className="lp-preview-header">
          <span className="lp-preview-brand"><CampusBusLogo size={24} /><Wordmark /></span>
          <span className="lp-preview-account"><Icon name="bell" /><Icon name="profile" /></span>
        </div>
        <div className="lp-preview-body">
          <ul className="lp-preview-sidebar" aria-label="Example dashboard sections">
            {sidebar.map(([icon, label]) => <li key={label}><Icon name={icon} />{label}</li>)}
          </ul>
          <div className="lp-preview-content">
            <div className="lp-preview-toolbar">
              <h2 id="tracking-title">Live Bus Tracking <span className="lp-demo-badge">Demo</span></h2>
              <span className="lp-campus-select">Your Campus <span aria-hidden="true">⌄</span></span>
            </div>
            <div className="lp-preview-grid">
              <div className="lp-map">
                <div className="lp-map-viewport">
                  <CampusMap stop={stop} zoom={zoom} />
                  <div className="lp-map-zoom" aria-label="Demo map zoom">
                    <button type="button" aria-label="Zoom in" disabled={zoom === 1} onClick={() => setZoom(1)}>+</button>
                    <button type="button" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(0)}>−</button>
                  </div>
                </div>
                <div className="lp-map-details">
                  <div className="lp-map-bus"><BusMark front /> <strong>Bus 02</strong> <span>On Route</span></div>
                  <div className="lp-demo-stop" aria-live="polite">
                    <div><Icon name="pin" /> <b>Next Stop:</b> {stop.next}</div>
                    <div><Icon name="clock" /> <b>ETA:</b> {stop.eta}</div>
                  </div>
                  <button className="lp-demo-next" type="button" onClick={() => setStep((step + 1) % demoStops.length)}>Advance demo bus <Icon name="arrow" /></button>
                </div>
              </div>
              <ul className="lp-preview-roles" aria-label="Example dashboard roles">
                {dashboardRoles.map(({ icon, name, description, color }) => (
                  <li className={`lp-${color}`} key={name}>
                    <Icon name={icon} />
                    <div><strong>{name}</strong><small>{description}</small></div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
