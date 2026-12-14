import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useIsDemo } from '../lib/rolePath';

interface ConsentStatus { purposeVersion: number; available: boolean; optedIn: boolean; hasStoredChoice: boolean }
const path = '/api/analytics-consent';

export function AnalyticsPrivacy() {
  const demo = useIsDemo();
  const [status, setStatus] = useState<ConsentStatus>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void api<ConsentStatus>('GET', path, undefined, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setStatus(result); })
      .catch(() => {});
    return () => controller.abort();
  }, [demo]);

  if (demo || !status || (!status.available && !status.hasStoredChoice)) return null;

  async function change(optIn: boolean) {
    if (!status || busy) return;
    setBusy(true);
    setNotice('');
    try {
      if (optIn) await api('PUT', path, { purposeVersion: status.purposeVersion });
      else await api('DELETE', path);
      setStatus({ ...status, optedIn: optIn, hasStoredChoice: optIn });
      setNotice(optIn ? 'You opted in to optional analytics.' : 'You opted out. Your saved analytics activity was removed.');
    } catch {
      setNotice('Could not update your choice. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="card" aria-labelledby="optional-analytics-title">
    <h2 className="card-title" id="optional-analytics-title">Optional analytics</h2>
    <p>Help improve CampusBus by sharing the day you save a route, open live tracking, start a trip, or create an assignment. It can also record approved campaign labels from tagged public links you open while signed in. This does not collect your location, and your choice does not affect bus tracking.</p>
    <p>CampusBus keeps activity for up to 91 calendar days and campaign labels for up to 30 calendar days. You can turn this off and remove your records anytime.</p>
    <button className="btn" type="button" disabled={busy} onClick={() => void change(!status.hasStoredChoice)}>
      {status.hasStoredChoice ? 'Opt out and remove analytics activity' : 'Opt in to optional analytics'}
    </button>
    {notice && <p role="status">{notice}</p>}
  </section>;
}
