import { useEffect, useState } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { api } from '../../lib/api';
import type { AnalyticsRange } from '../../lib/founderAnalytics';
import { usePlatformAuth } from '../../lib/platformAuth';

type Metrics = { clicks: number | null; impressions: number | null; ctr: number | null; position: number | null };
type Row = Metrics & { label: string };
type SearchDay = Metrics & { date: string };
type ComparisonPeriod = Pick<Metrics, 'clicks' | 'impressions' | 'ctr'> & { start: string; end: string };
type Comparison = {
  status: 'available';
  current: ComparisonPeriod; previous: ComparisonPeriod;
  changes: { clicks: number; impressions: number; ctrPoints: number | null };
} | { status: 'insufficient_range' | 'incomplete_data' };
type Provider = {
  status: 'not_configured' | 'forbidden' | 'rate_limited' | 'unavailable' | 'ready' | 'partial';
  fetchedAt?: string; stale?: boolean; retryAt?: string; totals?: Metrics | null;
  comparisons?: { weekly: Comparison; monthly: Comparison };
  daily?: SearchDay[] | null;
  coverage?: { firstDay: string; lastDay: string; observedDays: number };
  indexing?: 'not_verified' | 'indexed' | 'not_indexed';
  providerBreakdown?: { dateSemantics: 'provider_snapshot'; queriesReportedDate?: string; pagesReportedDate?: string };
  inspection?: { path: '/'; canonical?: 'matches' | 'differs'; crawl?: 'allowed' | 'blocked'; lastCrawled?: string; httpStatus?: number };
  topQueries?: Row[] | null; topPages?: Row[] | null;
  sitemap?: { status: 'submitted' | 'not_found' | 'unavailable'; lastSubmitted?: string; lastRead?: string;
    processing?: 'pending' | 'success' | 'error' | 'unknown' };
};
type Result = { property: string; range: AnalyticsRange; google: Provider; bing: Provider };
const integer = new Intl.NumberFormat('en-IN');
const deltaInteger = new Intl.NumberFormat('en-IN', { signDisplay: 'exceptZero' });
const deltaPoints = new Intl.NumberFormat('en-IN', { signDisplay: 'exceptZero', maximumFractionDigits: 1 });
const timeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
});
const decimal = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 });
const statuses: Record<Provider['status'], string> = {
  ready: 'Reporting', partial: 'Partial data', not_configured: 'Not connected',
  forbidden: 'Property access required', unavailable: 'Unavailable', rate_limited: 'Temporarily rate limited'
};
function value(n: number | null | undefined, format = integer): string {
  return typeof n === 'number' && Number.isFinite(n) ? format.format(n) : 'Unavailable';
}
function Columns({ metrics }: { metrics: Metrics | null | undefined }) {
  return <><td>{value(metrics?.clicks)}</td><td>{value(metrics?.impressions)}</td>
    <td>{value(metrics?.ctr, percent)}</td><td>{value(metrics?.position, decimal)}</td></>;
}
function Breakdown({ title, rows, limit = 10 }: { title: string; rows?: Row[] | null; limit?: number }) {
  return <details><summary>{title}</summary>
    {!rows?.length
      ? <p>{Array.isArray(rows) ? 'No rows were returned for this period.' : 'This report is unavailable for the selected period.'}</p>
      : <div className="sa-search-table"><table><caption className="sa-search-caption">{title}</caption>
        <thead><tr><th scope="col">Result</th><th scope="col">Clicks</th><th scope="col">Impressions</th>
          <th scope="col">CTR</th><th scope="col">Position</th></tr></thead>
        <tbody>{rows.slice(0, limit).map((row, i) => <tr key={`${i}:${row.label}`}><th scope="row">{row.label}</th><Columns metrics={row} /></tr>)}</tbody>
      </table></div>}
  </details>;
}
function SearchRecommendation({ provider, name, href }: { provider: Provider; name: string; href: string }) {
  if (provider.status === 'not_configured' || provider.status === 'forbidden') {
    return <p>Verify or grant access to the exact URL-prefix property in <a href={href}>{name}</a>.</p>;
  }
  if (provider.sitemap?.status === 'not_found' || provider.sitemap?.processing === 'error') {
    return <p>Review the canonical sitemap in <a href={href}>{name}</a> before submitting it again.</p>;
  }
  if (provider.inspection?.canonical === 'differs' || provider.inspection?.crawl === 'blocked' ||
      (provider.inspection?.httpStatus ?? 0) >= 400) {
    return <p>Inspect the homepage in <a href={href}>{name}</a> before changing search copy.</p>;
  }
  const candidate = !provider.stale && provider.topPages?.find((row) =>
    (row.impressions ?? 0) >= 50 && row.ctr !== null && row.ctr < 0.02);
  if (candidate) {
    return <p>Review the search title and description for <strong>{candidate.label}</strong>: its CTR is {value(candidate.ctr, percent)} across {value(candidate.impressions)} impressions. Check ranking and query intent before changing it.</p>;
  }
  return <p>Inspect individual URLs in <a href={href}>{name}</a>. No page-level recommendation is supported by this report yet.</p>;
}
function Trend({ label, days }: { label: string; days?: SearchDay[] | null }) {
  const rows = days?.map(({ date, ...metrics }) => ({ label: date, ...metrics }));
  const peak = Math.max(1, ...(days?.map(({ clicks }) => clicks ?? 0) ?? []));
  return <>
    {!!days?.length && <figure className="sa-search-trend">
      <figcaption>{label} clicks by reporting day. Missing dates are not shown as zero.</figcaption>
      <div className="sa-search-spark" aria-hidden="true">{days.map(({ date, clicks }) =>
        <span key={date} title={date + ': ' + value(clicks)} style={{ height: (100 * (clicks ?? 0) / peak) + '%' }} />
      )}</div>
    </figure>}
    <Breakdown title={label + ' daily trend'} rows={rows} limit={90} />
  </>;
}
function ProviderRetry({ retryAt }: { retryAt?: string }) {
  if (!retryAt) return null;
  const stamp = Date.parse(retryAt);
  if (!Number.isFinite(stamp)) return null;
  return <p>Provider refresh paused until <time dateTime={retryAt}>{timeFormatter.format(stamp)} IST</time>.
    Refreshing the page does not bypass this limit.</p>;
}
function PeriodComparison({
  label, days, comparison, saved,
}: { label: string; days: number; comparison: Comparison; saved?: boolean }) {
  const title = days === 7 ? 'Weekly comparison' : 'Rolling 30-day comparison';
  if (comparison.status !== 'available') return <p><strong>{title}:</strong>{' '}
    {comparison.status === 'insufficient_range'
      ? <>Select at least {days * 2} completed reporting days.</>
      : <>Unavailable: one or both matching periods have missing reporting days.</>}</p>;
  const { current, previous, changes } = comparison;
  const rows = [
    ['Clicks', value(current.clicks), value(previous.clicks), value(changes.clicks, deltaInteger)],
    ['Impressions', value(current.impressions), value(previous.impressions), value(changes.impressions, deltaInteger)],
    ['CTR', value(current.ctr, percent), value(previous.ctr, percent),
      changes.ctrPoints === null ? 'Unavailable' : value(changes.ctrPoints, deltaPoints) + ' pp']
  ];
  return <div className="sa-search-period">
    <p><strong>{title}{saved ? ' · Saved data' : ''}</strong></p>
    <p>Current: {current.start} to {current.end}. Previous: {previous.start} to {previous.end}.</p>
    <div className="sa-search-period-table" tabIndex={0} role="region" aria-label={label + " comparison metrics"}>
      <table>
        <caption className="sa-search-caption">{label} · {days}-day change</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col">Current</th><th scope="col">Previous</th>
          <th scope="col">Change</th></tr></thead>
        <tbody>{rows.map(([metric, currentValue, previousValue, delta]) =>
          <tr key={metric}><th scope="row">{metric}</th><td>{currentValue}</td><td>{previousValue}</td><td>{delta}</td></tr>)}</tbody>
      </table>
    </div>
  </div>;
}
function SearchComparisons({ label, provider }: { label: string; provider: Provider }) {
  if (!provider.comparisons) return <p>Weekly and rolling 30-day comparisons are unavailable.</p>;
  return <details className="sa-search-periods">
    <summary>{label} period comparisons</summary>
    <PeriodComparison label={label} days={7} comparison={provider.comparisons.weekly} saved={provider.stale} />
    <PeriodComparison label={label} days={30} comparison={provider.comparisons.monthly} saved={provider.stale} />
    <p>Each period is compared with the immediately preceding equal-length period. CTR changes are percentage points (pp).</p>
  </details>;
}
function BacklinkCoverage() {
  return <section className="sa-search-backlinks" aria-labelledby="sa-search-backlinks">
    <h3 id="sa-search-backlinks">Backlinks &amp; referring domains</h3>
    <p>Unavailable in this dashboard. Google Search Console and Bing link reports are not fetched automatically here. Neither means zero backlinks.</p>
    <p>Scope: these are separate provider reports. DA and DR are not provided.</p>
  </section>;
}
export function PlatformSearch({ range, revision }: { range: AnalyticsRange; revision: number }) {
  const { reportError } = usePlatformAuth();
  const params = new URLSearchParams(range).toString();
  const key = `${params}/${revision}`;
  const [result, setResult] = useState<{ key: string; data: Result | null }>();
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api<Result>('GET', `/api/super-admin/analytics/search?${params}`, undefined, controller.signal)
        .then((data) => { if (!controller.signal.aborted) setResult({ key, data }); })
        .catch((error: unknown) => {
          if (!controller.signal.aborted && !reportError(error)) setResult({ key, data: null });
        });
    });
    return () => controller.abort();
  }, [key, params, reportError]);
  const data = current?.data;
  const providers = data ? [
    { key: 'google', label: 'Google Search Console', result: data.google, href: 'https://search.google.com/search-console/' },
    { key: 'bing', label: 'Bing Webmaster Tools', result: data.bing, href: 'https://www.bing.com/webmasters/' }
  ] : [];
  return <section className="card sa-search-report" aria-labelledby="sa-search-heading">
    <h2 id="sa-search-heading" className="card-title">Search performance</h2>
    <p>Google shows web search. Bing reports its own search surfaces. Compare trends separately rather than adding totals. Recent days and some details may be unavailable.</p>
    {!current && <p role="status">Loading search reports…</p>}
    {current && !data && <p role="status">Search reports are unavailable for these dates. Try a completed date range or refresh.</p>}
    {data && <>
      <p className="sa-search-property"><strong>{data.property}</strong> · Report period {data.range.start} to {data.range.end}.</p>
      <p className="sa-search-scroll-note">Swipe the table to see all metrics.</p>
      <div className="sa-search-table" tabIndex={0} role="region" aria-label="Scrollable search comparison">
        <table><caption className="sa-search-caption">Search engine comparison</caption>
          <thead><tr><th scope="col">Search engine</th><th scope="col">Clicks</th><th scope="col">Impressions</th>
            <th scope="col">CTR</th><th scope="col">Position</th></tr></thead>
          <tbody>{providers.map(({ key, label, result: provider }) => <tr key={key}>
            <th scope="row">{label}<span>{statuses[provider.status]}{provider.stale ? ' · Saved data' : ''}</span></th>
            <Columns metrics={provider.totals} />
          </tr>)}</tbody>
        </table>
      </div>
      <div className="sa-search-providers">{providers.map(({ key, label, result: provider, href }) => <section key={key} className="sa-search-provider" aria-labelledby={`sa-search-${key}`}>
        <h3 id={`sa-search-${key}`}>{label}</h3>
        <ProviderRetry retryAt={provider.retryAt} />
        {provider.fetchedAt && <p>Fetched <time dateTime={provider.fetchedAt}>{formatKolkataDateTime(provider.fetchedAt)} IST</time>.</p>}
        {provider.coverage && <p>{provider.coverage.observedDays} reporting days, {provider.coverage.firstDay} to {provider.coverage.lastDay}.</p>}
        <p>Homepage indexing: {provider.indexing === 'indexed' ? 'Indexed' : provider.indexing === 'not_indexed' ? 'Not indexed' : 'Unverified'}.</p>
        {provider.inspection && <p>
          {provider.inspection.canonical && <>Canonical: {provider.inspection.canonical === 'matches' ? 'Matches the homepage' : 'Differs from the homepage'}. </>}
          {provider.inspection.crawl && <>Crawl: {provider.inspection.crawl}. </>}
          {provider.inspection.lastCrawled && <>Last crawled <time dateTime={provider.inspection.lastCrawled}>{provider.inspection.lastCrawled.slice(0, 10)}</time>. </>}
          {provider.inspection.httpStatus && <>Crawl response: HTTP {provider.inspection.httpStatus}.</>}
        </p>}
        <p>Sitemap: {provider.sitemap?.status === 'submitted' ? 'Submission found' : provider.sitemap?.status === 'not_found' ? 'No submission found' : 'Unavailable'}.
          {provider.sitemap?.processing && <> Processing: {provider.sitemap.processing}. </>}
          {provider.sitemap?.lastRead && <> Last read <time dateTime={provider.sitemap.lastRead}>{provider.sitemap.lastRead.slice(0, 10)}</time>. </>}
          {' '}A sitemap submission does not verify indexing.</p>
        <SearchRecommendation provider={provider} name={label} href={href} />
        {provider.providerBreakdown && <p>Top-query and top-page reports use Bing's own snapshot, not the date filter.
          {provider.providerBreakdown.queriesReportedDate && <> Queries: {provider.providerBreakdown.queriesReportedDate}.</>}
          {provider.providerBreakdown.pagesReportedDate && <> Pages: {provider.providerBreakdown.pagesReportedDate}.</>}
        </p>}
        <SearchComparisons label={label} provider={provider} />
        <Trend label={label} days={provider.daily} />
        <Breakdown title={`${label} top queries`} rows={provider.topQueries} />
        <Breakdown title={`${label} top pages`} rows={provider.topPages} />
      </section>)}</div>
    </>}
    <BacklinkCoverage />
  </section>;
}
