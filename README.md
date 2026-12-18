# Prism

**Your entire business. Every perspective.**

Prism is a business operating environment for an independent developer managing Relish, Votic, Spectra and additional products. Marketing and growth are the long-term focus. This repository currently provides a working **single-owner local application**, not a completed hosted production release.

## Implemented and verified

- Six-workspace responsive navigation, product headquarters, global product/month selection and light/dark themes.
- Persistent products, unlimited application creation, campaign drafts and local draft/active/completed lifecycle changes.
- Manual USD financial records, integer-cent totals, monthly revenue, actual calendar-year revenue, estimated profit excluding taxes and daily revenue chart.
- Versioned transactional SQLite migrations preserving the original schema; product foreign keys and financial indexes.
- Eight-hour server-side sessions with hashed session identifiers, HttpOnly/SameSite cookies, logout revocation and login throttling. Local API clients can still use bearer authentication.
- Mutation audit records, request-size limits, strict calendar validation, SQL binding, escaped UI content, CSP and loopback binding.
- Per-product read-only public GitHub release configuration and manual synchronization. Upserts deduplicate releases by product and source identifier. Source links, timestamps and errors appear in Products and Intelligence.

Unavailable subscribers are explicitly labeled. Manual financial records do not establish complete revenue coverage. No externally published content, paid API calls, live AI generation or cloud provisioning occurs.

## Local development

Requires Node 24+ and npm. Runtime uses Node HTTP, crypto and SQLite built-ins; development tools are locked in package-lock.json.

```powershell
npm ci --ignore-scripts
$env:PRISM_TOKEN = [guid]::NewGuid().ToString()
$env:PRISM_TOKEN # retain the key to unlock the workspace
npm start
```

Open http://127.0.0.1:4310. Unlock exchanges the access key for a session cookie; the browser clears its in-memory key after login. Reload currently shows the unlock prompt again even while a valid cookie remains; session restoration UI is planned. Lock workspace revokes the current session. Do not store the workspace key in browser storage or commit it.

Environment variables:

| Variable                 | Purpose                                                                         |
| ------------------------ | ------------------------------------------------------------------------------- |
| PRISM_TOKEN              | Required workspace/API key, at least 24 characters; inject privately            |
| PRISM_DATA_DIR           | SQLite directory, defaults to data                                              |
| PORT                     | Loopback HTTP port, defaults to 4310                                            |
| PLAYWRIGHT_BROWSERS_PATH | Optional persistent browser cache; use the same path for installation and tests |

## Architecture and repository

A modular monolith keeps local operation inexpensive. server.js owns the HTTP boundary, database.js owns schema migrations, domain.js owns financial/date logic, github.js owns the provider adapter, public/ owns the browser UI, tests/ owns API/migration/connector regressions and browser/ owns Chromium journeys and axe checks. No runtime dependencies or microservices are required.

The original main branch contained only a README heading. Work is on codex/prism-foundation in [draft PR #1](https://github.com/Bmajor1997/Prism/pull/1). Shared TypeScript domain packages, a React UI, Tauri desktop shell and future mobile client remain planned architecture work; they are not implemented platforms.

## Database, backups and retention

Startup applies numbered migrations under transactions and records applied versions. Existing products, entries and campaigns are preserved. Subsequent tables store sessions, mutation audits, product integrations and development events. Expired sessions are removed during login. Audit and development records currently have no automatic retention cleanup or deletion interface.

Stop the server before copying the entire data directory to a private backup. Restore while stopped by replacing the directory with a verified backup from the same application version. Test recovery on a separate copy before relying on it. No managed or encrypted backup service is configured. Local files need OS-level access protection and disk encryption for sensitive business data.

## GitHub integration

In Products or Intelligence, choose a product and save an owner/repository identifier. Press Sync releases to fetch the latest 30 public releases. Successful syncs have a one-minute cooldown. Syncs are explicit and read-only; no repositories are modified. Existing stored releases remain visible on provider failures, alongside the error and last-success timestamp.

The adapter uses only api.github.com, disables redirects, applies a ten-second timeout and validates source URLs before displaying links. Normalization and provider failures are tested with deterministic mocked responses. A live connector read for Bmajor1997/Votic succeeded on December 18, 2026 and returned zero published releases; that is not a claim about Git tags or other repositories.

Official references: [release API](https://docs.github.com/en/rest/releases/releases), [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). Public reads require no credential and allow 60 unauthenticated requests/hour per IP. No paid plan is activated. Private repositories, OAuth, encrypted credentials, pagination, automatic jobs, retries/backoff, webhooks and deletion reconciliation are not yet implemented.

RevenueCat, analytics, Firebase/cloud, email and social providers remain unconnected. Each requires separate official API validation and credential setup. Their absence does not break local records. No revenue or subscription data is inferred from GitHub activity.

## Testing and CI/CD

```powershell
npm run format:check
npm run lint
npm test
npm run test:coverage
npm run build
npx playwright install chromium
npm run test:browser
```

Six Node tests cover financial aggregation and isolation, annual versus monthly periods, date rollover, authenticated API behavior, product references, campaign statuses, session issuance/revocation, repeated migrations, connector host restrictions and provider errors. Two browser journeys cover product/campaign/finance operations and desktop/mobile accessibility and overflow. Coverage reports do not include the separately spawned API process; no comprehensive coverage percentage is claimed.

Assurance runs Windows/Linux formatting, ESLint, tests, syntax validation and dependency audits; Chromium/axe checks with screenshots; actionlint, zizmor and full-history gitleaks. Pinned actions use read-only permissions, jobs have timeouts and the required gate rejects failed/skipped prerequisites. Browser reports and screenshots are retained for 14 days. Recipe, audio and native packaging checks from other projects are not applicable yet. License compliance automation is excluded.

The preceding campaign increment passed [run 50378290832](https://github.com/Bmajor1997/Prism/actions/runs/50378290832). Foundation changes are validated in subsequent PR checks. Branch protection configuration, independent review and desktop packaging remain outstanding. No automatic merge or deployment is enabled.

## Production foundation still required

This increment is not completion of the production foundation. Hosted identity, account recovery, tenant authorization, Secure cookies over configured TLS, credential encryption, restore automation, complete session security coverage, request rate limits beyond login, dependency/static analysis expansion and independent review remain required before public hosting. Current sessions authenticate a single local owner. Do not expose the loopback prototype through a public proxy.

GitHub release visibility is an initial connector, not a complete integration framework. Revenue ingestion needs provenance, provider-level idempotency, reconciliation, refunds, currencies, shared expense allocation and missing-data semantics before automated financial reporting. Financial forms currently support USD manual records only.

## Costs and next milestones

Local runtime has no vendor service fees; hardware, electricity, backups and storage are excluded. GitHub Actions availability/billing depends on the owner's plan. No paid infrastructure is provisioned.

Next: finish hosted account security and shared typed domain architecture; implement a durable job/credential framework; then verified RevenueCat subscription/revenue ingestion and business notifications. Later phases add full campaign scheduling, consent-aware email, approved publishing, Studio brands/assets/media, persistent AI conversations with budgets, attribution, research and mobile/desktop clients. Studio currently displays its planned state. Autonomous repository repair, unsupervised ads, expensive continuous agents and enterprise collaboration are deferred.
