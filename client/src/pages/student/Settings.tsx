import { Icon } from '../../components/student/Icons';
import { AnalyticsPrivacy } from '../../components/AnalyticsPrivacy';
import { ProductFeedback } from '../../components/ProductFeedback';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useIsDemo } from '../../lib/rolePath';
import { useStudent } from '../../components/student/StudentLayout';
import { useState } from 'react';

export function StudentSettingsPage() {
  const { user } = useAuth();
  const isDemo = useIsDemo();
  const college = useApiData<{ campus: { name: string; transportEmail: string | null } }>('/api/campus');
  const { theme, chooseTheme: choose } = useStudent();

  return (
    <section className="nb-page nb-ride-settings" aria-labelledby="settings-title">
      <div>
        <h1 id="settings-title" className="nb-page-title">Settings</h1>
        {!isDemo && <p>Manage your account and preferences.</p>}
      </div>

      <section className="nb-panel nb-form-panel" aria-labelledby="account-heading">
        <header className="nb-panel-head nb-sky">
          <Icon name="user" /><h2 id="account-heading">Account</h2>
        </header>
        <dl className="nb-kv nb-kv-wide">
          <div>
            <dt>Name</dt>
            <dd>{user?.fullName}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{user?.email}</dd>
          </div>
          <div><dt>College</dt><dd>{college.data?.campus.name ?? (college.error ? 'Unavailable' : 'Loading…')}</dd></div>
          <div><dt>Transport contact</dt><dd>{college.data?.campus.transportEmail ? <a href={`mailto:${college.data.campus.transportEmail}`}>{college.data.campus.transportEmail}</a> : college.error ? 'Unavailable' : college.data ? 'Unpublished' : 'Loading…'}</dd>
          </div>
        </dl>
        {college.error && <p className="nb-alert nb-alert-warn" role="alert">{college.error} <button className="nb-btn" type="button" onClick={college.reload}>Retry</button></p>}
        {!isDemo && <p><Link className="nb-btn" to="/account/password">Change password</Link></p>}
      </section>

      <NotificationSettings />
      <section className="nb-panel nb-form-panel" aria-labelledby="theme-heading">
        <header className="nb-panel-head nb-yellow">
          <Icon name="moon" /><h2 id="theme-heading">Theme</h2>
        </header>
        <fieldset className="nb-fieldset">
          <legend className="sr-only">Choose a theme for this device</legend>
          <label className="nb-radio">
            <input type="radio" name="theme" value="light" checked={theme === 'light'} onChange={() => choose('light')} />
            Light
          </label>
          <label className="nb-radio">
            <input type="radio" name="theme" value="dark" checked={theme === 'dark'} onChange={() => choose('dark')} />
            Dark
          </label>
        </fieldset>
        <p className="nb-fineprint">The theme is saved on this device only.</p>
      </section>
      {!isDemo && <section className="nb-panel nb-form-panel nb-privacy">
        <header className="nb-panel-head"><Icon name="lock" /><h2>Privacy &amp; feedback</h2></header>
        <AnalyticsPrivacy />
        <ProductFeedback />
      </section>}
    </section>
  );
}

type Preferences = { trips: boolean; service: boolean; announcements: boolean; chat: boolean };
const labels = {
  trips: 'Trip starts and boarding stop approaches',
  service: 'Route changes, delays and cancellations',
  announcements: 'Important campus announcements',
  chat: 'Unread trip chat'
} satisfies Record<keyof Preferences, string>;

function NotificationSettings() {
  const saved = useApiData<{ preferences: Preferences }>('/api/notifications/preferences');
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const values = draft ?? saved.data?.preferences;
  return (
    <section className="nb-panel nb-form-panel" aria-labelledby="notices-heading">
      <header className="nb-panel-head nb-sky"><Icon name="bell" /><h2 id="notices-heading">Notifications</h2></header>
      {saved.error && <p role="alert">{saved.error} <button className="nb-btn" type="button" onClick={saved.reload}>Retry</button></p>}
      {saved.loading && !values && <p role="status">Loading notification settings…</p>}
      {values && <form onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setNotice(null);
        try {
          await api('PUT', '/api/notifications/preferences', values);
          setNotice({ text: 'Notification settings saved.' });
          saved.setData({ preferences: values });
          setDraft(null);
        } catch (error) {
          setNotice({ text: error instanceof Error ? error.message : 'Could not save notification settings.', error: true });
        } finally {
          setBusy(false);
        }
      }}>
        <fieldset className="nb-fieldset" disabled={busy}>
          <legend className="sr-only">Show transport updates for</legend>
          {(Object.keys(labels) as (keyof Preferences)[]).map((key) =>
            <label className="nb-radio" key={key}>
              <input type="checkbox" checked={values[key]} onChange={(event) => { setNotice(null); setDraft({ ...values, [key]: event.target.checked }); }} />
              {labels[key]}
            </label>
          )}
        </fieldset>
        <button type="submit" className="nb-btn" disabled={busy}>{busy ? 'Saving…' : 'Save notification settings'}</button>
      </form>}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
  );
}
