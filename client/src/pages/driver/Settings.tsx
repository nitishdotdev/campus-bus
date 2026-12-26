import { AnalyticsPrivacy } from '../../components/AnalyticsPrivacy';
import { ProductFeedback } from '../../components/ProductFeedback';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { applyTheme, currentTheme } from '../../lib/theme';
import { useDriver } from '../../components/driver/DriverLayout';
import { PanelHead, permissionText } from '../../components/driver/DriverParts';

export function DriverSettingsPage() {
  const p = usePath();
  const isDemo = useIsDemo();
  const { user, signOut } = useAuth();
  const d = useDriver();
  const navigate = useNavigate();
  const [theme, setTheme] = useState<'light' | 'dark'>(() => currentTheme());
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const pickTheme = (next: 'light' | 'dark') => {
    applyTheme(next);
    setTheme(next);
  };

  const doSignOut = async () => {
    setSigningOut(true);
    setError(null);
    try {
      await signOut();
      navigate('/', { replace: true });
    } catch {
      setError('Sign-out failed. Check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <section className="nb-page" aria-labelledby="settings-title">
      <div className="nb-page-head">
        <div>
          <h1 id="settings-title" className="nb-page-title">Settings</h1>
          <p>Manage your account and preferences.</p>
        </div>
      </div>

      <section className="nb-panel" aria-labelledby="account-heading">
        <PanelHead tone="yellow" icon="user" title="Driver profile" id="account-heading" />
        <div className="nb-panel-body">
          <dl className="nb-kv-grid">
            <div><dt>Name</dt><dd>{user?.fullName}</dd></div>
            <div><dt>Email</dt><dd>{user?.email}</dd></div>
            <div><dt>Assigned bus</dt><dd>{d.data?.assignment?.busCode ?? 'None assigned'}</dd></div>
          </dl>
          {!isDemo && <p className="nb-fineprint">Driver accounts are created by the transport office. Name and email changes go through the office.</p>}
        </div>
      </section>

      {!isDemo && <section className="nb-panel" aria-labelledby="theme-heading">
        <PanelHead tone="sky" icon="sun" title="Appearance" id="theme-heading" />
        <div className="nb-panel-body">
          <fieldset className="nb-filter">
            <legend>Theme on this device</legend>
            <label className="nb-radio">
              <input type="radio" name="theme" checked={theme === 'light'} onChange={() => pickTheme('light')} />
              Light
            </label>
            <label className="nb-radio">
              <input type="radio" name="theme" checked={theme === 'dark'} onChange={() => pickTheme('dark')} />
              Dark
            </label>
          </fieldset>
        </div>
      </section>}

      <section className="nb-panel" aria-labelledby="gps-settings-heading">
        <PanelHead tone="green" icon="pin" title="Location and tracking" id="gps-settings-heading" />
        <div className="nb-panel-body">
          {isDemo ? <p>Simulated in this tab. No device GPS or location permission is needed.</p> : <>
          <p>Location permission: <strong>{permissionText(d.telemetry)}</strong></p>
          <p className="nb-muted">Location is shared only during an active trip, using your browser's GPS. Change the permission in your browser's site settings.</p>
          </>}
          <Link className="nb-btn" to={p('/driver/live-location')}>Open Live Location</Link>
        </div>
      </section>

      {!isDemo && <>
      <section className="nb-panel" aria-labelledby="security-heading">
        <PanelHead tone="pink" icon="lock" title="Account security" id="security-heading" />
        <div className="nb-panel-body">
          <p>To change your password, use the password page. It also ends your other sessions.</p>
          <div className="nb-inline-actions">
            <Link className="nb-btn" to="/account/password">Change password</Link>
            <button type="button" className="nb-btn nb-btn-danger" onClick={doSignOut} disabled={signingOut}>
              {signingOut ? 'Signing out…' : 'Sign out on this device'}
            </button>
          </div>
          {error && <p className="nb-alert nb-alert-error" role="alert">{error}</p>}
        </div>
      </section>
      </>}
      {!isDemo && <section className="nb-panel driver-privacy">
        <PanelHead tone="yellow" icon="lock" title="Privacy and Feedback" id="privacy-heading" />
        <div className="nb-panel-body">
          <AnalyticsPrivacy />
          <details>
            <summary>Product feedback</summary>
            <ProductFeedback />
          </details>
        </div>
      </section>}
    </section>
  );
}
