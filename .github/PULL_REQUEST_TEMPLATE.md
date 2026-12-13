## Summary

<!-- What changes, and why. Link the issue if there is one: Closes #NNN -->

## Type of change

- [ ] Bug fix
- [ ] Feature
- [ ] Refactor or cleanup (no intended behaviour change)
- [ ] Documentation only
- [ ] Repository, CI or tooling

## Affected areas

- [ ] Public landing page or public pages (SEO metadata from `publicSite.ts` only)
- [ ] Student dashboard
- [ ] Driver dashboard
- [ ] College administrator dashboard
- [ ] Platform administrator dashboard
- [ ] Live tracking, GPS or ETA
- [ ] Authentication, sessions or password recovery
- [ ] API, realtime or database schema

## Verification

<!-- Paste the exact commands you ran and their actual results. Do not tick a gate you did not run. -->

- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run test:e2e` (for user-journey changes)
- [ ] `npm run build`
- [ ] Regression test added for any fixed bug

Tested revision: <!-- commit SHA -->

## Screenshots for visual changes

<!-- Before and after, at the widths in DESIGN.md. Use synthetic data only. -->

## Security and tenant isolation

- [ ] No new endpoint lacks `requireAuth` for its roles
- [ ] Role, status and ownership are not taken from the request body
- [ ] Tenant (college) scoping is preserved for every query touched
- [ ] No secrets, personal data or precise locations added to code, logs, fixtures or screenshots

## Database migrations

- [ ] No migration
- [ ] New migration file added; applied migrations were not edited
- [ ] Rollback or recovery considerations are described below

## Accessibility and responsiveness

- [ ] Keyboard and focus behaviour checked
- [ ] Reduced motion respected
- [ ] Loading, empty, error and offline states covered

## Documentation

- [ ] README, AGENTS.md, DEVELOPMENT.md or other docs updated where behaviour changed
- [ ] Not applicable

## Deployment and rollback

<!-- Does this change production configuration, the API, the frontend, or the database? What is the rollback? -->

## Known limitations

<!-- Anything reviewers should know that is not covered above. -->
