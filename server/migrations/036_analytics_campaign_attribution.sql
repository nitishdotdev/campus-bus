-- First allowed touch, after verified account consent. No raw URLs, queries or referrers.
CREATE TABLE public.analytics_campaign_attribution (
  user_id BIGINT NOT NULL,
  grant_id BIGINT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('instagram', 'linkedin', 'x', 'whatsapp', 'google', 'bing', 'github', 'college')),
  medium TEXT CHECK (medium IN ('social', 'organic', 'referral', 'community')),
  campaign TEXT CHECK (campaign = 'public-launch-2026-12'),
  first_seen_on DATE NOT NULL,
  PRIMARY KEY (user_id, grant_id),
  FOREIGN KEY (user_id, grant_id) REFERENCES public.analytics_consents(user_id, grant_id) ON DELETE CASCADE
);
CREATE INDEX analytics_campaign_attribution_retention_idx ON public.analytics_campaign_attribution (first_seen_on);
