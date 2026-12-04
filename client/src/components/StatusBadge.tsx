import { STATUS_LABEL, type TrackingStatus } from '@campusbus/shared';

export function StatusBadge({ status }: { status: TrackingStatus }) {
  return (
    <span className={`badge badge-${status.toLowerCase()}`}>
      <span className="badge-dot" aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}
