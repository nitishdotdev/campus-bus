import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { acquisitionPath, parseCampaign } from '../../lib/analytics/acquisition';

export function CampaignAttribution() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();

  useEffect(() => {
    if (!user || pathname === '/demo' || !acquisitionPath(window.location.origin, pathname)) return;
    const tag = parseCampaign(search);
    if (!tag) return;
    const controller = new AbortController();
    // Anonymous visits never reach this code path. Persist nothing in the browser.
    void api<{ optedIn: boolean; available: boolean }>('GET', '/api/analytics-consent', undefined, controller.signal)
      .then((consent) => {
        if (controller.signal.aborted || !consent.optedIn || !consent.available) return;
        return api('POST', '/api/analytics-campaign', {
          source: tag.utm_source,
          ...(tag.utm_medium ? { medium: tag.utm_medium } : {}),
          ...(tag.utm_campaign ? { campaign: tag.utm_campaign } : {})
        }, controller.signal);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [user, pathname, search]);

  return null;
}
