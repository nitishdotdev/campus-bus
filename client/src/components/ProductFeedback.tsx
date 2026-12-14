import { useRef, useState, type FormEvent } from 'react';
import { feedbackApi, feedbackError, feedbackLabels, type FeedbackCategory } from '../lib/feedback';
import { useIsDemo } from '../lib/rolePath';
import './feedback.css';

export function ProductFeedback() {
  const isDemo = useIsDemo();
  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [message, setMessage] = useState('');
  const [rating, setRating] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);
  const pending = useRef(false);
  const [showWithdrawal, setShowWithdrawal] = useState(false);

  if (isDemo) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const text = message.trim();
    if (text.length < 10 || text.length > 1000) {
      setNotice({ error: true, message: 'Enter a message of 10–1,000 characters.' });
      return;
    }
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await feedbackApi.submit({ category, message: text, ...(rating ? { rating: Number(rating) } : {}) });
      setMessage('');
      setRating('');
      setNotice({ error: false, message: 'Feedback sent. Thank you!' });
    } catch (error) {
      setNotice({ error: true, message: feedbackError(error, 'Could not send feedback. Your message is still here; try again.') });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function withdraw() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const result = await feedbackApi.withdraw();
      setShowWithdrawal(false);
      setNotice({ error: false, message: result.deleted ? 'Your submitted feedback was removed.' : 'You have no feedback to remove.' });
    } catch (error) {
      setNotice({ error: true, message: feedbackError(error, 'Could not remove your feedback. Try again.') });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="card cb-feedback" aria-labelledby="product-feedback-title">
      <h2 id="product-feedback-title" className="card-title">Product feedback</h2>
      <p>Report a bug, suggest an improvement, or tell us what works. For urgent transport issues, contact your college transport office.</p>
      <form onSubmit={(event) => void submit(event)} aria-busy={busy}>
        <label className="field">Feedback type
          <select value={category} onChange={(event) => setCategory(event.currentTarget.value as FeedbackCategory)} disabled={busy}>
            {(Object.keys(feedbackLabels) as FeedbackCategory[]).map((value) => <option key={value} value={value}>{feedbackLabels[value]}</option>)}
          </select>
        </label>
        <label className="field">Satisfaction rating (optional)
          <select value={rating} onChange={(event) => setRating(event.currentTarget.value)} disabled={busy}>
            <option value="">No rating</option>
            <option value="1">1 — Very dissatisfied</option>
            <option value="2">2 — Dissatisfied</option>
            <option value="3">3 — Neutral</option>
            <option value="4">4 — Satisfied</option>
            <option value="5">5 — Very satisfied</option>
          </select>
        </label>
        <label className="field">Message
          <textarea value={message} onChange={(event) => setMessage(event.currentTarget.value)} required rows={4}
            maxLength={1000} minLength={10} disabled={busy} aria-describedby="product-feedback-privacy" />
        </label>
        <p id="product-feedback-privacy">Visible to the CampusBus platform team. Do not include phone numbers, email addresses, locations, passwords, or other sensitive information.</p>
        <button className="btn" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send feedback'}</button>
      </form>
      {showWithdrawal ? <div>
        <p>Remove all feedback you’ve submitted? This removes the messages and ratings from the platform inbox.</p>
        <button type="button" className="btn" disabled={busy} onClick={() => void withdraw()}>Remove my submitted feedback</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setShowWithdrawal(false)}>Cancel removal</button>
      </div> : <button type="button" className="btn" disabled={busy} onClick={() => setShowWithdrawal(true)}>Manage submitted feedback</button>}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
    </section>
  );
}
