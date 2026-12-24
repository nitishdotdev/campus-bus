import './management.css';
import { arrivalLabel } from '../../lib/currentForecast';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { ApiError } from '../../lib/api';
import { pushDialog } from '../../lib/dialogStack';

/** Human-readable text for a failed request. Never shows raw server internals. */
export function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
}

/** Field-level validation reasons from the server replace the generic message, so the user sees what to fix. */
export function failureText(err: unknown): string {
  if (!(err instanceof ApiError)) return errText(err);
  const reasons: string[] = [];
  if (Array.isArray(err.details)) {
    for (const d of err.details as { path?: unknown; message?: unknown }[]) {
      if (d && typeof d.message === 'string') reasons.push(typeof d.path === 'string' && d.path ? `${d.path}: ${d.message}` : d.message);
    }
  }
  return reasons.length > 0 ? reasons.join(' ') : err.message;
}

export interface AdminNoticeMessage {
  tone: 'success' | 'error';
  text: string;
}

/** Kolkata wall-clock date and time, or an em dash when there is no value. */
export function whenText(iso: string | null | undefined): string {
  return iso ? formatKolkataDateTime(iso) : '—';
}

/** "3 min ago" style text for activity lists. Falls back to the full date after a day. */
export function relativeText(iso: string, nowMs: number = Date.now()): string {
  const diffS = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (diffS < 60) return 'just now';
  if (diffS < 3600) return `${Math.floor(diffS / 60)} min ago`;
  if (diffS < 86_400) return `${Math.floor(diffS / 3600)} h ago`;
  return formatKolkataDateTime(iso);
}

/** Estimated time to the next stop, or "Unavailable" when the server could not estimate it. */
export function etaText(seconds: number | null, uncertainty: number | null, confidence?: 'low' | 'medium'): string {
  return arrivalLabel(seconds, uncertainty, confidence);
}

/** Inline status line. Use role="alert" for failures and role="status" for confirmations. */
export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'success'; children: ReactNode }) {
  return (
    <p className={`admin-notice admin-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/**
 * A control that is visible but cannot work yet. It names the gap and says what to do instead,
 * so no button is ever silently dead and no feature is faked.
 */
export function Unsupported({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="dispatch-limit">
      <summary>{title} · unavailable</summary>
      <p>{children}</p>
    </details>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="admin-empty">{children}</p>;
}

/** Loading, empty and error states for an async list, so each page handles them the same way. */
export function AsyncStatus({ loading, error, empty, children }: { loading: boolean; error: string | null; empty: boolean; children?: ReactNode }) {
  if (error) return <Notice tone="error">{error}</Notice>;
  if (loading) return <p className="admin-loading" role="status">Loading…</p>;
  if (empty) return <EmptyState>{children}</EmptyState>;
  return null;
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation for destructive or consequential actions. Focus starts on Cancel,
 * Escape cancels, and focus returns to the element that opened it.
 */
export function ConfirmDialog({ title, message, confirmLabel, danger = false, onConfirm, onCancel }: ConfirmProps) {
  const titleId = useId();
  const descriptionId = useId();
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const cancelHandler = useRef(onCancel);
  cancelHandler.current = onCancel;
  useEffect(() => {
    if (!backdrop.current || !panel.current) return undefined;
    // Share the same focus trap and opener restoration as platform confirmations.
    return pushDialog({ backdrop: backdrop.current, panel: panel.current, close: () => cancelHandler.current() });
  }, []);
  return (
    <div className="admin-modal-backdrop" ref={backdrop}>
      <div className="admin-modal" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1} ref={panel}>
        <h2 id={titleId}>{title}</h2>
        <div className="admin-modal-body" id={descriptionId}>{message}</div>
        <div className="admin-modal-actions">
          <button className="admin-btn" type="button" onClick={onCancel}>Cancel</button>
          <button className={`admin-btn ${danger ? 'admin-btn-danger' : 'admin-btn-primary'}`} type="button" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Scrolls to and focuses an element with the given id when the page opens with #hash or ?new=1. */
export function useFocusTarget(targetId: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const el = document.getElementById(targetId);
    if (el) {
      el.scrollIntoView({ block: 'start' });
      (el.querySelector('input, select, textarea, button') as HTMLElement | null)?.focus();
    }
  }, [targetId, enabled]);
}

/** Page heading row shared by every administrator page. */
export function PageHeader({ title, lead, actions }: { title: string; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="admin-page-head">
      <div>
        <h1 className="admin-page-title">{title}</h1>
        {lead && <p className="admin-page-lead">{lead}</p>}
      </div>
      {actions && <div className="admin-page-actions">{actions}</div>}
    </header>
  );
}

/** Deleting the last record of a page can leave an empty offset with no pager. */
export function useEmptyPageRecovery(
  count: number | undefined, loading: boolean, error: string | null, offset: number, setOffset: (offset: number) => void
) {
  useEffect(() => {
    if (count === 0 && offset > 0 && !loading && !error) setOffset(0);
  }, [count, loading, error, offset, setOffset]);
}
