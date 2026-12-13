import { PRODUCTION_ORIGIN } from '../publicSite';

/** Raw query strings and referrers must never be passed to product analytics. */
const allow = {
  utm_source: ['instagram', 'linkedin', 'x', 'whatsapp', 'google', 'bing', 'github', 'college'],
  utm_medium: ['social', 'organic', 'referral', 'community'],
  utm_campaign: ['public-launch-2026-12'],
  utm_content: ['story', 'launch-post', 'readme', 'team-share'],
  utm_term: ['bus-tracking', 'campus-transport'],
} as const;

type Key = keyof typeof allow;
type Value<K extends Key> = (typeof allow)[K][number];
export type Campaign = Readonly<{ [K in Key]?: Value<K> } & { utm_source: Value<'utm_source'> }>;
export type Attribution = Readonly<{ first: Campaign; last: Campaign; firstAt: number; lastAt: number }>;

const valid = <K extends Key>(key: K, input: string | undefined): Value<K> | undefined =>
  input !== undefined && (allow[key] as readonly string[]).includes(input)
    ? (input as Value<K>)
    : undefined;

const day = 24 * 60 * 60 * 1000;
export const ATTRIBUTION_TTL_MS = 30 * day;

/** Explicitly enumerated destinations; no auth, dashboard or arbitrary route. */
export const ACQUISITION_PATHS = [
  '/', '/features', '/how-it-works', '/about', '/faq', '/live-bus-tracking',
  '/for-students', '/for-drivers', '/for-colleges', '/demo',
] as const;

export function acquisitionPath(origin: string, pathname: string): string | null {
  if (origin !== PRODUCTION_ORIGIN) return null;
  return (ACQUISITION_PATHS as readonly string[]).includes(pathname) ? pathname : null;
}

/** Pure helper. Does not read cookies, write browser storage, or send a request. */
export function parseCampaign(search: string): Campaign | undefined {
  if (search.length > 1024) return;
  const query = new URLSearchParams(search);
  function get<K extends Key>(key: K): Value<K> | undefined {
    const values = query.getAll(key);
    return values.length === 1 ? valid(key, values[0]) : undefined;
  }
  const utm_source = get('utm_source');
  if (!utm_source) return;
  const utm_medium = get('utm_medium');
  const utm_campaign = get('utm_campaign');
  const utm_content = get('utm_content');
  const utm_term = get('utm_term');
  return {
    utm_source,
    ...(utm_medium && { utm_medium }),
    ...(utm_campaign && { utm_campaign }),
    ...(utm_content && { utm_content }),
    ...(utm_term && { utm_term }),
  };
}

/** Caller must discard stored state when consent is withdrawn. A direct visit does not overwrite last touch. */
export function updateAttribution(
  current: Attribution | undefined,
  incoming: Campaign | undefined,
  now: number,
  consent: boolean,
): Attribution | undefined {
  if (!consent || !Number.isSafeInteger(now) || now < 0) return;
  const previous = current && Number.isSafeInteger(current.firstAt) &&
    Number.isSafeInteger(current.lastAt) && current.firstAt >= 0 &&
    current.firstAt <= current.lastAt && current.lastAt <= now &&
    now - current.firstAt < ATTRIBUTION_TTL_MS ? current : undefined;
  if (!incoming) return previous;
  if (previous) return { ...previous, last: incoming, lastAt: now };
  return { first: incoming, last: incoming, firstAt: now, lastAt: now };
}
