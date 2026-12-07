import { Link } from 'react-router-dom';

export function SessionUnavailable({ retry }: { retry: () => void }) {
  return (
    <main id="main" className="page cb-recovery" tabIndex={-1}>
      <h1>Could not check your session</h1>
      <p role="status">Your network or the service may be unavailable. We haven’t confirmed whether you’re signed in.</p>
      <button className="btn" type="button" onClick={retry}>Check again</button>
      <Link to="/">Return to the start page</Link>
    </main>
  );
}
