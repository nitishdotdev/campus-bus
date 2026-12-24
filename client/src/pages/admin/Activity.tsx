import { useState } from 'react';
import { AsyncStatus, PageHeader, whenText } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { useApiData } from '../../lib/useApiData';

/** Human labels for audit actions. Unknown actions are shown as their raw text. */
export const ACTION_LABELS: Record<string, string> = {
  'bus.created': 'Bus added',
  'bus.updated': 'Bus updated',
  'bus.archived': 'Bus deleted',
  'bus.restored': 'Bus restored',
  'driver.created': 'Driver account created',
  'user.active': 'Account enabled',
  'user.disabled': 'Account disabled',
  'user.temporary_password_issued': 'Temporary password issued',
  'user.password_changed': 'Password changed',
  'route.created': 'Route created',
  'route.updated': 'Route updated',
  'route.stops_replaced': 'Stops replaced',
  'route.schedules_replaced': 'Departure times replaced',
  'route.service_notice': 'Service notice updated',
  'assignment.created': 'Trip assigned',
  'assignment.acknowledged': 'Assignment confirmed by driver',
  'assignment.ended': 'Assignment ended',
  'incident.resolved': 'Incident resolved',
  'announcement.created': 'Announcement published',
  'announcement.updated': 'Announcement changed',
  'announcement.archived': 'Announcement deleted',
  'announcement.restored': 'Announcement restored',
  'college.settings_updated': 'College settings updated',
  'admin.recovered': 'Administrator recovered (CLI)',
  'admin.bootstrapped': 'Administrator created (CLI)'
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

interface AuditRow {
  id: number;
  action: string;
  entity: string;
  entityId: number | string | null;
  createdAt: string;
  actorName: string | null;
}

/**
 * Full audit log, newest first. The meta field is deliberately not rendered: it can hold
 * sensitive detail, and passwords and tokens are never recorded in the first place.
 */
export function ActivityPage() {
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ items: AuditRow[]; total: number }>(`/api/admin/audit?limit=${PAGE_SIZE}&offset=${offset}`);

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Activity"
        lead="Every administrative change, newest first. Details are left out of this view on purpose."
      />

      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.items.length === 0}
      >
        No activity has been recorded yet.
      </AsyncStatus>

      {list.data && list.data.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
          <table className="admin-table">
            <caption>Activity log</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Actor</th>
                <th scope="col">Action</th>
                <th scope="col">Entity</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((e) => (
                <tr key={e.id}>
                  <td>{whenText(e.createdAt)}</td>
                  <td>{e.actorName ?? 'System'}</td>
                  <td>{actionLabel(e.action)}</td>
                  <td>{e.entityId !== null && e.entityId !== undefined ? `${e.entity} ${e.entityId}` : e.entity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && <Pager label="activity" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}
    </div>
  );
}
