import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../landing/Artwork';
import { campusRoles } from '../../lib/publicSite';

const demos = {
  student: { title: 'Student Demo', detail: 'Find your bus and check its ETA.' },
  driver: { title: 'Driver Demo', detail: 'Start a trip and follow the stops.' },
  admin: { title: 'College Admin Demo', detail: 'Manage the fleet and assign drivers.' },
} as const;

export function TryDemo({ landing = false }: { landing?: boolean }) {
  const titleId = useId();
  return (
    <section className={landing ? 'lp-section lp-demos' : 'cb-try-demo'} aria-labelledby={titleId}>
      <h2 id={titleId}>Just exploring? Try a demo.</h2>
      {landing && <p>No signup required. All trips and data are simulated.</p>}
      <div className={landing ? 'lp-demo-options' : 'cb-try-demo-options'}>
        {campusRoles.map(({ role, color }) => {
          const { title, detail } = demos[role];
          return (
            <Link key={role} to={`/demo/${role}`} className={landing ? `lp-demo-option lp-${color}` : `cb-try-demo-option cb-role-${role}`}
              aria-label={title} aria-describedby={landing ? `${titleId}-${role}` : undefined}>
              {landing ? <>
                <Icon name={role} />
                <span><strong>{title}</strong><span id={`${titleId}-${role}`}>{detail}</span></span>
                <Icon name="arrow" />
              </> : title}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
