import { useEffect, useId, useRef, type ReactNode } from 'react';
import { pushDialog } from '../../lib/dialogStack';

/**
 * A modal dialog managed by the shared dialog stack. Only the topmost dialog responds to Escape and Tab, dialogs
 * beneath it are inert, scroll is held while any dialog is open, and focus returns to the control that opened it.
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!backdrop.current || !panel.current) return undefined;
    return pushDialog({
      backdrop: backdrop.current,
      panel: panel.current,
      close: () => closeRef.current()
    });
  }, []);

  return (
    <div
      className="sa-modal-backdrop"
      ref={backdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeRef.current();
      }}
    >
      <div className="sa-modal card" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel}>
        <div className="sa-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn btn-ghost" onClick={() => closeRef.current()} aria-label={`Close ${title}`}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
