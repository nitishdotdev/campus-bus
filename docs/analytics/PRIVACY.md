# Growth measurement privacy gate

This draft sends no analytics events to a third party. Native analytics uses
existing database records, returns aggregates only to an MFA-verified Super
Admin, and does not store new events. Treat committed server outcomes separately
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
