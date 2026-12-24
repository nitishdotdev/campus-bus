import { useEffect } from 'react';
import { useApiData } from '../lib/useApiData';

interface ServiceNotice {
  id: number;
  routeId: number;
  routeName: string;
  scheduleId: number;
  serviceDate: string;
  status: 'delayed' | 'cancelled';
  note: string;
}

export function useServiceNotices() {
  const data = useApiData<{ notices: ServiceNotice[] }>('/api/service-notices');
  const { reload } = data;
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) reload();
    }, 15_000);
    return () => clearInterval(timer);
  }, [reload]);
  return data;
}

export function ServiceNotices({ routeId }: { routeId?: number }) {
  const service = useServiceNotices();
  return <ServiceNoticeList service={service} routeId={routeId} />;
}

/** Pass an existing subscription when the screen also uses notices for timetable calculations. */
export function ServiceNoticeList({ service, routeId }: {
  service: ReturnType<typeof useServiceNotices>;
  routeId?: number | undefined;
}) {
  const { data, error } = service;
  const notices = data?.notices.filter((notice) => routeId === undefined || notice.routeId === routeId);
  if (error && !notices?.length) return <p role="status">Service notices are temporarily unavailable.</p>;
  if (!notices?.length) return null;
  return (
    <section className="nb-alert nb-alert-warn" aria-label="Service changes">
      <ul>
        {notices.map((notice) => (
          <li key={notice.id}><strong>{notice.routeName} · {notice.status === 'cancelled' ? 'Cancelled' : 'Delayed'}</strong> · <time dateTime={notice.serviceDate}>{notice.serviceDate}</time> · {notice.note}</li>
        ))}
      </ul>
    </section>
  );
}
