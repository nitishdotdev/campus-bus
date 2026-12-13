# Growth measurement privacy gate

This draft sends no analytics events to a third party. Native analytics uses
existing database records and returns aggregates only to an MFA-verified
Super Admin. Optional first-party activity observations are disabled by default. Treat committed server outcomes separately
from browser intent. Do not add browsing or personal data to auth requests.

The source for rollout review is the [DPDP Act and Rules hub](https://www.meity.gov.in/data-protection-framework)
and the [Gazette commencement schedule](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf).
The Act's child-tracking restrictions and consent provisions have a notified
staggered commencement. CampusBus can be used by students under 18: keep
behavioral tracking off unless eligibility and any necessary protections
are established and independently reviewed. Unknown eligibility is not
permission. Do not assume an exception applies or claim legal compliance.

Third-party go-live checklist:

- Confirm optional, specific consent, offline behavior, a versioned choice,
  privacy disclosures, and a working withdrawal opt-out. No provider sends
  or script loads prior to the eligible user's choice.
- Allowlisted production marketing routes only. Never include auth or private
  routes, raw referrers, query strings, cookies/session data, credentials,
  email, phone, GPS, private messages, tenant or explicit user account IDs.
  Confirm actual request/response on wire using synthetic canaries; a
  beforeSend hook alone is not evidence for automatically appended fields.
- Exclude known staff/test accounts, automation, CI, smoke and synthetic
  activity; treat demo interest separately from adoption. No session
  replay, broad autocapture, or person-level profiles in this phase.
- Test consent rejection/withdrawal, logout and switching without
  cross-account linkage, delivery failure, retention, deletion in each
  data store, and no effect on signup or tracking.
- Review billing/spend and owner configuration. Keep provider keys with
  privileged access server-side, never in a browser bundle, docs, or chat.

## Product feedback

Authenticated college users may send bug reports, feature requests, or
general feedback through Settings. The message is shown as plain text,
unenriched, and visible in the MFA-protected platform inbox only. The form
warns against contact details, precise locations or secrets. It is not for
transport emergencies. The recorded submitter link is not returned by the
inbox; it exists to enforce the daily quota and limit withdrawal to one's
own feedback. No free-form content is copied to the analytics pipeline.

Feedback expires after 90 days. A signed-in user can remove their submitted
message text and ratings sooner. A quota record remains until 24 hours after
submission, with hourly batch cleanup. Account hard deletion, where permitted
by existing audit constraints, cascades to corresponding feedback. These
are live store controls; backup and recovery retention follows the existing
database policy.

## First-party activity enablement remains blocked

Do not enable `ANALYTICS_ACTIVITY_ENABLED` in production merely because the
fixture exclusions are set. This first-party, account-linked feature requires
a separate privacy decision and a verified, fail-closed eligibility and
withdrawal mechanism appropriate for users whose ages are not established.
A durable consent or opt-out record, where needed, requires its own
authorization, testing, and handling for account disable and privacy requests.
No third-party tracker is approved as a workaround. Keep the flag unset or
false in production and preview until these gates pass.
