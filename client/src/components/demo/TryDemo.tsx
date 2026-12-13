import { Link } from 'react-router-dom';

// One-click entry to the public demo from the sign-in and sign-up pages. It carries no credentials and
// does not touch the real session. Only roles whose demo is complete are listed.

export function TryDemo() {
  return (
    <section className="cb-try-demo" aria-labelledby="try-demo-title">
      <h2 id="try-demo-title">Just exploring? Try a demo.</h2>
      <div className="cb-try-demo-options">
        <Link className="cb-try-demo-option cb-role-student" to="/demo/student">Student Demo</Link>
        <Link className="cb-try-demo-option cb-role-driver" to="/demo/driver">Driver Demo</Link>
      </div>
    </section>
  );
}
