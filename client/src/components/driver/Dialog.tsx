import { useEffect, useRef, type ReactNode } from 'react';
import { pushDialog } from '../../lib/dialogStack';
import { Icon } from '../student/Icons';

/**
 * Modal dialog backed by the shared dialog stack: focus moves inside on open, Tab stays inside
 * while open, Escape closes only the topmost dialog, background scroll locks, and focus returns
 * to the trigger on close.
 */
export function Dialog({ titleId, title, onClose, children }: { titleId: string; title: string; onClose: () => void; children: ReactNode }) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (!backdrop || !panel) return;
    return pushDialog({ backdrop, panel, close: () => onCloseRef.current() });
  }, []);

  return (
    <div ref={backdropRef} className="nb-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCloseRef.current()}>
      <div ref={panelRef} className="nb-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="nb-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="nb-icon-btn" aria-label="Close dialog" onClick={() => onCloseRef.current()}>
            <Icon name="close" size={18} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
