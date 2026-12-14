/** Only the listed campaign labels may cross the analytics boundary. */
export const ACQUISITION_CATALOG = {
  utm_source: ['instagram', 'linkedin', 'x', 'whatsapp', 'google', 'bing', 'github', 'college'],
  utm_medium: ['social', 'organic', 'referral', 'community'],
  utm_campaign: ['public-launch-2026-12'],
  utm_content: ['story', 'launch-post', 'readme', 'team-share'],
  utm_term: ['bus-tracking', 'campus-transport'],
} as const;
