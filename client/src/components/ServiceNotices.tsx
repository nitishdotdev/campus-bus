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
  useEffect(() => {
    if (data.loading) return;
    const timer = setTimeout(data.reload, 15_000);
    return () => clearTimeout(timer);
  }, [data.loading, data.reload]);
  return data;
}

export function ServiceNotices() {
  const notices = useServiceNotices();
  return <ServiceNoticesList source={notices} />;
}

export function ServiceNoticesList({ routeId, source }: { routeId?: number; source: ReturnType<typeof useServiceNotices> }) {
  const { data, error } = source;
  const notices = data?.notices.filter((notice) => routeId === undefined || notice.routeId === routeId);
  if (error && !notices?.length) return <p role="status">Service notices are temporarily unavailable.</p>;
  if (!notices?.length) return null;
  return (
    <section className="nb-alert nb-alert-warn" aria-label="Service changes">
      {error && <p role="status">Showing the last available service notices.</p>}
      <ul>
        {notices.map((notice) => (
          <li key={notice.id}><strong>{notice.routeName} · {notice.status === 'cancelled' ? 'Cancelled' : 'Delayed'}</strong> · <time dateTime={notice.serviceDate}>{notice.serviceDate}</time> · {notice.note}</li>
        ))}
      </ul>
    </section>
  );
}
