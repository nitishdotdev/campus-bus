import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';

type Page = { items: { slug: string; name: string }[]; next: string | null };

/** Two native, keyboard-accessible controls rather than a custom combobox. No option is preselected. */
export function CollegeDirectory({ selected, onSelect, onUseInvitation, selectionError }: { selected: string; onSelect: (slug: string) => void; onUseInvitation: () => void; selectionError?: string }) {
  const [q, setQ] = useState('');
  const [cursors, setCursors] = useState<string[]>(['']);
  const after = cursors.at(-1) ?? '';
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const params = new URLSearchParams({ q });
    if (after) params.set('after', after);
    const timer = window.setTimeout(() => {
      api<Page>('GET', '/api/auth/student-colleges?' + params, undefined, ctl.signal)
        .then(data => { if (ctl.signal.aborted) return;
          if (!Array.isArray(data?.items)
            || data.items.some(college => typeof college?.slug !== 'string' || typeof college?.name !== 'string')
            || (data.next !== null && typeof data.next !== 'string')) {
            throw new Error('Invalid directory response');
          }
          setPage(data); })
        .catch((err: unknown) => { if (!ctl.signal.aborted) setError(err instanceof ApiError ? err.message : 'Colleges could not be loaded.'); });
    }, 180);
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, [q, after, retry]);

  const directoryIsEmpty = page?.items.length === 0 && !q.trim() && !after;

  function clearResults() { setPage(null); setError(null); onSelect(''); }
  return <>
    <div className="field">
      <label htmlFor="college-search">Search colleges</label>
      <input id="college-search" type="search" autoComplete="off" maxLength={80} value={q}
        onChange={event => { clearResults(); setCursors(['']); setQ(event.target.value); }} />
    </div>
    <div className="field">
      <label htmlFor="college-selection">Your college</label>
      <select id="college-selection" required value={selected} onChange={event => onSelect(event.target.value)}
        disabled={!page?.items.length} aria-invalid={Boolean(selectionError)} aria-describedby={selectionError ? 'college-help college-error' : 'college-help'}>
        <option value="">Select a college</option>
        {page?.items.map(college => <option key={college.slug} value={college.slug}>{college.name} ({college.slug})</option>)}
      </select>
      <p className="fineprint" id="college-help">Choose the college you attend. This selection is self-declared, not verified by the institution.</p>
      {selectionError && <p id="college-error" className="field-error">{selectionError}</p>}
    </div>
    {error ? <div><p className="alert alert-error" role="alert">{error}</p><button type="button" className="btn btn-ghost" onClick={() => { clearResults(); setRetry(v => v + 1); }}>Retry college search</button></div> :
      !page ? <p role="status">Loading colleges…</p> :
      !page.items.length ? <div>
        <p role="status">{directoryIsEmpty
          ? 'No colleges are currently open for public signup. Ask your college transport office for an invitation code.'
          : 'No colleges match. Try a different name or ask your transport office for an invitation.'}</p>
        {directoryIsEmpty && <button type="button" className="btn btn-ghost" onClick={onUseInvitation}>Use an invitation code</button>}
        {q && <button type="button" className="btn btn-ghost" onClick={() => {
          clearResults(); setQ(''); setCursors(['']); document.getElementById('college-search')?.focus();
        }}>Clear search</button>}
        <Link to="/contact">Contact CampusBus about college onboarding</Link>
      </div> :
      <p className="fineprint" role="status">{page.items.length} {page.items.length === 1 ? 'college' : 'colleges'} on this page.</p>}
    {cursors.length > 1 && <button type="button" className="btn btn-ghost" onClick={() => { clearResults(); setCursors(v => v.slice(0, -1)); }}>Previous colleges</button>}
    {page?.next && <button type="button" className="btn btn-ghost" onClick={() => { clearResults(); setCursors([...cursors, page.next!]); }}>More colleges</button>}
  </>;
}
