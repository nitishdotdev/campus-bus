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

## First-party activity eligibility and user choice

Optional activity remains disabled by default. When offered, a Student or
Driver can opt in explicitly from Settings only if that account has an
unexpired, trusted eligibility attestation and is not excluded. Unknown
eligibility, a missing or outdated choice, a disabled account, an inactive
college, or an active platform grant prevents recording. The app cannot
issue or extend attestations; no rules infer age from a role or request a
date of birth. Do not provision production attestations until the owner
has approved and verified the trusted source and scope.

Activity writes are tied to the current grant. Withdrawal is available
even if collection is turned off, via the signed-in account, and deletes
the consent and linked activity from the live store. Older unlinked rows
are excluded from all metrics and age out under normal retention. The
MFA-only engagement snapshot is read live rather than cached. Recovery
must not restore active collection before reconciling later withdrawals.
The choice covers a signed-in account’s allowlisted campaign labels on public pages only. Campaign labels expire after 30 IST calendar days and are removed when the account withdraws. Raw URLs, query strings and referrers are not stored. No third-party collection or guest tracking is authorized by this choice.
