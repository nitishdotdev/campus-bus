# Platform owner provisioning

The Admin sign-in at `/signin?role=admin` checks the password and database grant. A platform administrator completes MFA before receiving a platform session. Other administrators go to their college dashboard. The platform dashboard has a **Switch to College Admin** control that replaces the platform session with a college-scoped session.

## Configure the production environment in GitHub

Open [Settings → Environments → production](https://github.com/nitishdotdev/campus-bus/settings/environments). Restrict deployments to the `main` branch. Configure the required reviewer rules for the production environment and have a second authorized maintainer review production runs where available. The [owner workflow](https://github.com/nitishdotdev/campus-bus/actions/workflows/provision-platform-owner.yml) also enforces the repository, the branch, the dispatching owner and the explicit confirmation.

Add these as **environment secrets** in `production`:

| Name | Value |
|---|---|
| `SUPER_ADMIN_EMAIL` | The authorized owner's email, as agreed privately. |
| `SUPER_ADMIN_PASSWORD` | A unique password, 16–128 characters. Keep it in your password manager. |
| `SUPER_ADMIN_ENROLLMENT_CODE` | A separate random 43-character code using only letters, digits, `_` and `-`. Generate it in your password manager and retain it privately for the initial sign-in. |
| `CAMPUSBUS_OWNER_PROVISION_DATABASE_URL` | Approved write-capable connection string to the direct `ep-aged-waterfall-bi1y0lfe.c-5.ap-southeast-1.aws.neon.tech` endpoint, database `campusbus`. Use the Neon **production** branch and an approved short-lived DB credential. The command verifies the exact target and uses certificate-verified TLS. |

The production database must already have migration 028. Render must already have its existing `PLATFORM_MFA_KEY`. The workflow reads its secrets only for the provisioning step. It reports the outcome without printing values, including the enrollment code.

## Run the owner operation and enroll

1. In [Provision the CampusBus platform owner](https://github.com/nitishdotdev/campus-bus/actions/workflows/provision-platform-owner.yml), select **Run workflow** on `main` and operation **provision**. Confirm the owner email, the slug and exact display name of the existing active college, and the production confirmation. Run as the repository owner.
2. Open the [Admin sign-in](https://mycampusbus.vercel.app/signin?role=admin). Enter the owner email and password. When asked, re-enter the password and enter the separate enrollment code. The authorization expires 15 minutes after it is issued and is consumed when MFA enrollment succeeds.
3. Enter the displayed setup key into your authenticator, submit its current code, and save the recovery codes in your password manager. The next Admin sign-in uses the same password and your authenticator or an unused recovery code.
4. After enrollment, delete `SUPER_ADMIN_PASSWORD` and `SUPER_ADMIN_ENROLLMENT_CODE` from GitHub. Revoke the temporary DB credential and delete `CAMPUSBUS_OWNER_PROVISION_DATABASE_URL`. Subsequent logins use the database password hash and enrolled authenticator.

If the first code expires before enrollment, replace the enrollment secret with a fresh random value and use **renew-enrollment** with the original owner scope confirmation and the current password secret. Renewal verifies the database password and is limited to the originally provisioned account before its first completed enrollment. Once enrolled, use established authenticator and recovery procedures.

A repeated **provision** run for the same active owner, grant and college succeeds without changing them. If an account with the email or a Gmail alias already exists without this workflow's provisioning record, the workflow stops. Escalating or recovering an existing account is a separate operation.
