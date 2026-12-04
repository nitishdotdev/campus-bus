export const PAGE_SIZE = 20;

/** Previous and next controls for an offset-paged list. Renders nothing when everything fits on one page. */
export function Pager({
  label,
  total,
  limit,
  offset,
  onChange
}: {
  label: string;
  total: number;
  limit: number;
  offset: number;
  onChange: (offset: number) => void;
}) {
  if (total <= limit) return null;
  const from = offset + 1;
  const to = Math.min(offset + limit, total);
  return (
    <nav className="pager" aria-label={`${label} pages`}>
      <span className="muted" aria-live="polite">Showing {from}–{to} of {total}</span>
      <div className="cta-row">
        <button className="btn" type="button" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Previous<span className="sr-only"> page of {label}</span>
        </button>
        <button className="btn" type="button" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
          Next<span className="sr-only"> page of {label}</span>
        </button>
      </div>
    </nav>
  );
}
