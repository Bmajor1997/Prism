# Prism

Your entire business. Every perspective.

Prism centralizes an independent software business. This initial implementation is a **local, single-owner prototype**, not a production release.

## Repository inspection

Original main contained only this README heading. No source, dependencies, workflows, repository instructions or established stack existed. Work branch: codex/prism-foundation.

## Implemented

Responsive six-workspace navigation, light/dark appearance, SQLite persistence, application creation, product headquarters and shared product filtering, campaign drafts, manual USD revenue/expense records, monthly recorded revenue, actual calendar-year revenue and estimated profit excluding taxes. Daily revenue chart uses native SVG tooltips. Unknown subscriber data is labeled unavailable. Initial products: Relish, Votic, Spectra; additional products have no fixed limit.

## Architecture and development

Node 24+ with built-in SQLite and HTTP server; browser ES modules and CSS. Zero third-party runtime dependencies keep this prototype inexpensive and independently runnable. Modular monolith: domain.js calculations, server.js HTTP/database boundary, public/ presentation. A shared TypeScript/React package architecture, authenticated hosted backend and Tauri desktop shell remain planned decisions for the next milestone; this prototype does not establish mobile or desktop binaries.

PowerShell:

```powershell
$env:PRISM_TOKEN = [guid]::NewGuid().ToString()
# Keep this token to unlock the UI
$env:PRISM_TOKEN
npm start
```

Open http://127.0.0.1:4310 and unlock with the token. Token is required, at least 24 characters, and held only in browser memory. Run npm test and npm run build. Build validates JavaScript syntax; no bundler is needed. Data is created in data/prism.sqlite. Back up that file while the server is stopped. Deleting it permanently removes all local records and recreates the initial products on restart.

## Data and security

SQLite startup schema creates products, entries and campaigns with product foreign keys, nonnegative integer cents and constrained entry kinds. SQL uses bound parameters. API endpoints require a timing-safe bearer-token comparison. Server binds only to loopback, limits request bodies, checks mutation origins, applies CSP and escapes dynamic UI values. Credentials and data are ignored by Git. No external data is ingested. Manual entries are counted as recorded; they do not establish complete financial coverage. No multi-account authorization, hosted sessions, encrypted credential vault, rate limiting or formal migration versioning exists yet. Do not expose this prototype on a network or use it as a hosted production service.

## Integration setup and limitations

No external integrations are implemented. RevenueCat, GitHub, analytics, cloud monitoring, email, social publishing and AI require official API investigation, permission review, credentials and live verification before implementation. The application makes no paid calls. AI, integration settings and notifications are not implemented. Studio clearly identifies its planned state. Subscription reporting, refunds, reconciliation, currency conversion, recurring revenue, period comparisons, custom date ranges, shared expense allocation and deduplicated ingestion remain unimplemented. Financial totals are manual USD records only; an empty ledger is not a claim that provider revenue is zero.

## Validation and CI

node --test covers integer financial aggregation, product isolation, estimated profit and actual annual revenue. CI runs tests and syntax validation. Browser accessibility, responsive screenshots, authentication/API integration tests, security review, desktop builds, live integrations and comprehensive end-to-end coverage remain required. No review approval or production readiness is claimed.

## Deployment and costs

Run locally using the instructions above. No cloud provisioning or deployment performed. Local runtime has no vendor service fees; device and storage costs are excluded. Hosted deployment requires proper sessions, TLS, tenant isolation, backups, migrations and operational security. AI/media costs are unestimated until providers are selected. Never enable paid generation without an authorized budget.

## Roadmap

1. Production foundation: shared TypeScript UI/domain packages, versioned migrations, proper account authentication and integration/API tests.
2. Business visibility: verified connectors, provenance, idempotent jobs, subscriptions, notifications and accurate complete reporting.
3. Marketing: scheduling, approved publishing, email consent and reporting.
4. Studio: brands, assets and media pipelines.
5. AI: persistent provider-independent conversations and authorized tool actions with usage budgets.
6. Intelligence: research, attribution and experiments.
7. Platform expansion: desktop, mobile and controlled automation.

Autonomous repository repair, unrestricted marketing agents, unsupervised ad spend, continuous expensive monitoring and enterprise collaboration are deferred. No genuine UI screenshots have been captured yet.

## CI/CD expansion (December 18)

Inspected live main-branch workflows in Spectra, Relish and Votic. Adapted Spectra's fail-closed required gate, read-only permissions, pinned actions and Windows checks; Relish's authenticated backend/security regression approach; and Votic's browser smoke tests and retained evidence. Profile, Github_portfolio and software-engineering-projects returned no workflows directory. Product-specific recipe, audio, native packaging and store-release workflows do not apply to the current Prism implementation. License compliance automation remains excluded as requested.

The Assurance workflow now runs format, ESLint, financial/API tests, coverage reporting, syntax build and dependency audit on Windows and Linux; Chromium user journeys and axe accessibility checks; actionlint, zizmor and full-history gitleaks scanning; and a Required assurance gate that rejects failed, cancelled or skipped prerequisites. All jobs have timeouts. Browser traces and reports are retained for 14 days. Tests use isolated local databases and no paid services.

Run `npm ci --ignore-scripts`, `npm run format:check`, `npm run lint`, `npm test`, `npm run build`, `npx playwright install chromium`, and `npm run test:browser`. For sandbox environments set PLAYWRIGHT_BROWSERS_PATH to a persistent workspace directory before both browser installation and execution. Coverage currently reports the parent test process only, not the spawned API server; it is not a comprehensive coverage claim. GitHub-hosted execution, workflow scanner results and branch-protection enforcement remain unverified until pushed. Configure Required assurance as a required branch-protection check after its first successful run. No automatic deployment, paid review, automatic merging or external messages are enabled.

Development continued with strict calendar-date validation and isolated server data-directory/port configuration to support real regression tests. Further hosted authentication and connector work remains planned.

## Verified GitHub delivery

Draft PR: https://github.com/Bmajor1997/Prism/pull/1. Run 50378059291 verified both Chromium journeys, desktop/mobile axe checks, Windows/Linux app checks, actionlint, zizmor and gitleaks. Fixed real contrast issues, accessible product-selector naming, repeat-run database contamination and Windows line endings. Screenshots and HTML browser reports are available in the run artifacts. Campaign lifecycle updates (draft, active, completed) now persist with product-bound updates and invalid-status regression coverage; these statuses do not publish content externally.

## Foundation and business visibility increment

Versioned transactional SQLite migrations now upgrade the original schema without deleting records. Added expiring eight-hour server-side sessions: browser login exchanges the workspace key for an HttpOnly, SameSite=Strict cookie; only a SHA-256 digest is stored. Lock workspace revokes that session. Login attempts are limited to ten per minute per loopback IP. Bearer authentication remains supported for local API clients. Audit records track successful mutations by endpoint and timestamp. This is still a single-owner, loopback-only deployment; multi-account isolation, password-based identity, recovery, hosted TLS/Secure cookies, retention controls and independent security review are not finished. Do not treat this increment as completion of the full production foundation.

Products and Intelligence now support per-product public GitHub repository configuration and manual release synchronization. Requests go only to api.github.com with redirects disabled and a ten-second timeout. Release records retain product, upstream identifier, source URL and publication date; repeated sync upserts prevent duplicate events. Sync status and errors are visible. Successful syncs have a one-minute cooldown. The connector reads up to 30 published releases; pagination, automatic jobs, OAuth/private repositories, credential vault, webhooks, advanced retry/backoff and repository deletion handling remain planned. No external writes or paid calls occur. Financial and subscriber sources remain unavailable until connected; this connector does not supply revenue.

Official API references checked: https://docs.github.com/en/rest/releases/releases and https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api. Public reads need no credential; unauthenticated REST allowance is 60 requests/hour per IP. No paid GitHub plan is activated. Tests use mocked connector responses; live provider verification is separate.

Database migration, connector normalization, invalid-host rejection, upstream rate-limit handling, session issuance/revocation and existing financial/API regressions run in CI. Back up the SQLite database with the server stopped before upgrading. Runtime still uses Node built-ins; test tools are development dependencies.
