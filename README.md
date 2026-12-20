# Prism

See the [design system](DESIGN_SYSTEM.md) and [synthetic workspace comparisons](screens/completion/README.md) for typography, branding, responsive behavior and screenshot testing.

**Your entire business. Every perspective.**

Prism is a business operating environment for an independent developer managing Relish, Votic, Spectra and additional products. Marketing and growth are the long-term focus. This repository currently provides a working **single-owner local application**, includes a hosted-mode implementation; production deployment and independent review are not yet verified.

## Implemented and verified

- Responsive workspace navigation, product headquarters, global product/month selection and light/dark themes.
- Persistent products, unlimited application creation, campaign drafts and local draft/active/completed lifecycle changes.
- Manual USD financial records, integer-cent totals, monthly revenue, actual calendar-year revenue, estimated profit excluding taxes and interactive revenue chart.
- Versioned transactional SQLite migrations preserving the original schema; product foreign keys and financial indexes.
- Eight-hour server-side sessions with hashed session identifiers, HttpOnly/SameSite cookies, logout revocation and login throttling. Local API clients can still use bearer authentication.
- Mutation audit records, request-size limits, strict calendar validation, SQL binding, escaped UI content, CSP and loopback binding.
- Per-product read-only public GitHub release configuration and manual synchronization. Upserts deduplicate releases by product and source identifier. Source links, timestamps and errors appear in Products and Intelligence.

Unavailable subscribers are explicitly labeled. Manual financial records do not establish complete revenue coverage. Publishing and cloud provisioning are disconnected. The optional text provider can incur charges when explicitly configured and invoked.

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

A modular monolith keeps local operation inexpensive. server.js owns the HTTP boundary, database.js owns schema migrations, domain.js owns financial/date logic, github.js owns the provider adapter, public/ owns the browser UI, tests/ owns API/migration/connector regressions and browser/ owns Chromium journeys and axe checks. Sharp handles image processing. Browser modules run directly without a bundler.

See [Workspace architecture and visual verification](WORKSPACE.md) for component boundaries, limitations, screenshot comparisons and test instructions. React, shared TypeScript packages, Tauri and native mobile clients remain planned.

Start on Overview. Use the sidebar to open a workspace or product headquarters. New workspaces default to dark mode. Saved theme preferences take precedence. Use Ctrl+K or Cmd+K to search records and jump between workspaces. Select a product and reporting month in the workspace heading. The theme button previews a change for this session. Save system, light or dark mode in Settings. On phones and tablets, More opens the full navigation.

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

## Hosted authentication, isolation, credential vault and recovery

Set `PRISM_MODE=hosted`, `PRISM_ORIGIN=https://your-host`, `PRISM_VAULT_KEY` to a securely generated 32-byte hex key, and `PRISM_REGISTRATION_KEY` to a private registration invitation. Inject these through your host secret manager. Hosted mode listens on port 4310 (or PORT) on all interfaces and requires an HTTPS origin; terminate TLS at a trusted reverse proxy that blocks direct public access to the backend port. Set `PRISM_TRUSTED_PROXY_IPS` to the comma-separated exact private IP addresses of that proxy (use a fixed address on the private container network). The supplied Caddy configuration overwrites `X-Prism-Client-IP` with its TCP client's address. Only configured proxy peers may supply this header; all other peers' forwarded headers are ignored. Configure this before hosting so login limits apply per client rather than to the shared proxy. Do not list public clients or broad shared proxy addresses. Each client has ten attempts per minute per authentication action; missing/invalid client addresses from trusted proxies fail closed. Do not use this mode without TLS. Cookies are Secure, HttpOnly, SameSite=Strict and expire after eight hours. Mutation origins must match the configured origin. Legacy workspace bearer access is disabled in hosted mode.

Create a business account with email, a 12–256-character password and the private registration invitation. Passwords use salted scrypt (N=32768, r=8, p=3). Each account currently owns one business; team membership and verified-email identity are not implemented. A cryptographically random recovery code is returned once. Store it in a password manager. Recovery replaces the password, rotates the single-use recovery code and revokes all sessions transactionally. The old code cannot be reused. Email reset delivery and MFA are not implemented. Losing both password and recovery code requires an administrator-led restore, not a password bypass.

Identity/session records live in identity.sqlite. Each authenticated account receives a distinct server-generated UUID database in tenants/. The server selects the database from the authenticated session, never from request parameters. All products, finances, campaigns, GitHub records and RevenueCat reports are thereby isolated. Existing local workspace data is retained separately and is not automatically assigned to the first registering account. Explicit administrative migration is needed to transfer that legacy data safely.

RevenueCat webhook secrets are encrypted with AES-256-GCM, fresh nonces and connector-ID authenticated context. The vault key remains outside SQLite and source control. Secrets are never included in state/report API responses. Saving a connection rotates its verification secret. Back up the vault key separately from encrypted databases; losing it makes existing credentials unrecoverable. Restore requires the matching key plus identity.sqlite and tenant databases from a consistent stopped-server backup. Key rotation tooling and external KMS integration remain planned; reconfigure connections when changing keys. This protects credential values, not all business data at rest: use encrypted volumes and restricted filesystem access as well.

## RevenueCat webhook and financial reporting

In Finance, choose the product, enter the RevenueCat app ID and a random Authorization header value at least 32 characters long. Save to receive the webhook path. Configure your HTTPS origin plus that path in RevenueCat, with the exact same Authorization value, filtered to the app. A connection supports one app per Prism product in this increment. RevenueCat webhooks require its Pro integration; no plan upgrades or dashboard writes were performed. No RevenueCat secret API key is needed for this inbound integration.

The webhook validates the encrypted verification secret and app ID before selecting the owning tenant/product. Payloads are limited to 64 KiB. Production initial purchases, renewals and non-renewing purchases produce estimated gross USD ledger rows. Customer-support cancellation/refund events produce separately tracked refunds; signed negative prices are normalized to refund amounts. Sandbox, dashboard TEST and unsupported lifecycle events do not become revenue. Unknown/missing prices are rejected rather than converted to zero. Event receipts and ledger writes commit together; retries deduplicate by event ID and duplicate transactions by product/transaction/kind. Stored ledger rows retain source event IDs, transaction IDs and reporting dates.

Finance exposes monthly and actual annual gross revenue, refunds and gross less refunds through `/api/report?month=YYYY-MM&product=...`. Provider reporting is explicitly separate from manual entries to prevent automatic double counting. No fees, taxes, payouts, accrued revenue, profit, historical backfill or reconciled subscriber count are inferred. Empty provider history is labeled unavailable. Webhook-only history is incomplete until backfilled and reconciled; this is not a general accounting ledger. Subscription status, refund reversals, partial refunds, transfer events, multi-app products and currency-specific store reporting remain future work.

References: [RevenueCat webhook setup](https://www.revenuecat.com/docs/integrations/webhooks), [event fields](https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields), [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

Nine local tests now include hosted account setup/login/recovery, cross-tenant access denial, authenticated webhook ingestion and replay, source-aware reports, vault integrity and refund deduplication. Live HTTPS deployment, provider delivery and credential recovery from actual backups remain unverified. No cloud resources, paid services or external messages were activated. Earlier roadmap notes about these capabilities describe the previous milestone; this section records the current implementation and its limits.

## Firebase, reconciliation, payouts and recovery increment

Firebase now appears next to RevenueCat in the product/finance integration panels. The adapter reads Firebase project metadata via the official Management API, validates project identifiers, fixes the remote host, disables redirects and times out after ten seconds. Use a short-lived OAuth access token with firebase.readonly or cloud-platform.read-only scope and appropriate IAM permissions; tokens are encrypted in the existing vault and excluded from state responses. Automatic OAuth refresh, service-account onboarding, billing, analytics, errors and performance APIs are not implemented. Expired tokens require replacement. Connected-source inspection confirmed accessible projects meals-and-mixers and votic-da5c4, but no Prism Firebase project. No projects or billing configurations were changed. Official reference: https://firebase.google.com/docs/reference/firebase-management/rest/v1beta1/projects/list.

Finance now accepts **user-supplied canonical RevenueCat event JSON**, in batches of 1–50 (also constrained by the API body-size limit), for historical backfill. Imports validate all rows before a transaction, share webhook deduplication keys and avoid duplicate transaction revenue. This is not a RevenueCat export downloader; store CSV and scheduled RevenueCat exports need separate mappings. Reconciliation compares product/month ledger gross and refunds with explicitly entered statement totals and a source reference. The result recomputes on every report; a matched comparison does not certify completeness, source authenticity or cross-product coverage.

Payout records track USD cash, fees, date and a unique statement reference per product. Payout cash is separate from revenue. Estimated profit before tax is provider gross less refunds, recorded manual expenses and recorded payout fees for the selected month; it is unavailable without provider revenue history. Do not also enter those fees as manual expenses. Settlement timing can differ from earning periods; full accrual accounting, multicurrency, fee allocation across settlement periods, verified bank matching and shared expense allocation remain unfinished.

Backup/restore tooling checks SQLite integrity, hashes database files, verifies the inventory and rejects corrupted backups and unsafe destinations. Stop Prism before use; open WAL/journal files are rejected. Example:

```powershell
node scripts/backup.js backup data work/backups/snapshot-001 --server-stopped
node scripts/backup.js restore work/backups/snapshot-001 work/recovered-001 --server-stopped
```

Both destinations must be new and outside the source. Restore never overwrites live data. Keep the vault key separately; the test suite verifies restored encrypted credentials decrypt with the matching key, financial records survive and tampering fails. This verifies recovery against generated test databases, not a real production backup. Backups themselves are not encrypted by this utility: use protected encrypted storage. Keep the server stopped when making the final verified restored directory active.

A Node container recipe and Caddy HTTPS reverse-proxy configuration are provided in Dockerfile and deploy/Caddyfile. They are preparation artifacts, not a deployed service. The data volume must be persistent and writable by the container's node user. Set hosted-mode secrets and PRISM_DOMAIN; place Caddy and Prism on a private container network, expose only Caddy's HTTPS/HTTP certificate ports and persist Caddy certificate data. Docker is unavailable in this workspace, so image build and public TLS validation are not yet verified. Never use ephemeral storage for SQLite or scale multiple independent replicas against it.

After deployment set PRISM_VERIFY_ORIGIN to the real HTTPS origin and run `node scripts/verify-https.js`. It verifies certificate trust using normal TLS validation, refuses redirects, checks hosted config/CSP and confirms unauthenticated state is rejected. This is a smoke test, not a complete penetration test.

Live verification status: RevenueCat's accessible Votic project is proj113f36f7; it currently has no webhook integrations. A stale connector-suggested project ID returned 403; listing accessible projects resolved the mismatch. No webhook destination was created because Prism has no live HTTPS origin or host selected. No Prism host secrets were present in the shell. HTTPS deployment and actual RevenueCat delivery remain blocked by that missing deployment, not marked successful. The user has not selected or authorized a paid hosting plan.

## Integration health and notifications

Home now displays persistent integration alerts instead of placeholder activity. GitHub and Firebase failures produce one alert per product/provider, avoiding duplicate notifications on refresh. Read/dismiss states persist; a successful sync resolves the alert, and a later failure reopens it unread. API actions are product-bound and tenant databases keep notification history isolated. The state API returns the latest 100 notifications; active alerts appear on Home under the current product filter. Pagination and notification preferences remain planned.

Authenticated RevenueCat deliveries now update a per-product last-received timestamp and request count. Counts include retries and are not transaction or subscriber counts. No deliveries is explicitly labeled unknown; it is not a claim of healthy live integration. No email/push notifications or background monitoring costs were added. Tests verify deduplication, acknowledgment persistence, resolution/recurrence and wrong-product rejection.

## Marketing campaigns and content planning

Campaigns now store objective, audience, optional USD-cent budget and start/end dates. Blank budgets mean unknown, not zero. Invalid/reversed date ranges and cross-product edits are rejected. Marketing includes standalone or campaign-linked content drafts with title/body/platform. Campaign association is checked against the owning product.

The content calendar is a month-filtered chronological list with unscheduled drafts visible. The global product filter scopes content and briefs. Approval transitions are enforced server-side: draft → review → approved → scheduled. Returning to draft clears the schedule and requires approval again. Schedules are explicit UTC, must be valid future timestamps, and persist after reload. Rescheduling keeps the existing approval unless returned to draft. No external publishing, email sending or spending is triggered. A visual month-grid, content editing/version history, campaign/platform calendar filters, asset attachment and external publishing adapters remain planned. Status changes represent local planning only; no published state is fabricated.

Marketing regression tests verify date/budget validation, product isolation, campaign linkage, approval bypass prevention, future scheduling and invalidation on returning to draft.

## Prism Studio planning workflow

Studio now supports product-specific brand kits (color, typography direction, tone and description), standalone video/image/copy creative projects, persistent scripts and project readiness, ordered storyboard scenes and duration totals. Each project shows the selected product's saved brand direction. Storyboard JSON export includes the project, brand kit and ordered scenes and explicitly marks mediaRendered=false. No campaign is required.

Projects, brands and scenes remain in each tenant database, with product-bound edits and exports. Validation rejects invalid brand colors, scene durations and cross-product access. Storyboards support up to 100 scenes, each 1–600 seconds. Editing/reordering existing scenes, logos and uploaded assets, actual font application, media editing/rendering, AI generation, paid provider calls and version history remain unfinished. Status ready describes planning readiness only, not an exported video. No media production fees are incurred.

## Customer feedback and product headquarters

Products now includes a manual customer feedback inbox: bugs, feature requests, support inquiries and reviews with source reference, priority, triage/resolution states and internal notes. The global product context scopes records; inbox controls show unresolved, urgent or resolved items. Counts distinguish open, urgent and resolved reports. High/urgent feedback creates one persistent Home alert per item, which resolves with the report and reopens on recurrence. Notes remain internal; no customer messages are sent.

Records and notes remain in tenant databases and all note/update actions verify product ownership. Text is escaped when displayed. Do not enter secrets or unnecessary customer personal information. App-store ingestion, sentiment/trend analysis, search/pagination, automatic deduplication across sources, attachments, editing and deletion/retention controls remain planned. Manual records are not presented as synchronized support data.

## Intelligence research and growth experiments

Intelligence now stores manual research notes and competitor observations with source URLs and explicit unverified/verified/estimate/AI labels. Verified labels require a source but remain a user assessment, not automatic fact checking. Source links reject credential-bearing and non-HTTP URLs; external content is not fetched or executed. Notes remain product- and tenant-scoped. Automated competitor scraping, live pricing comparison and source freshness checks remain unfinished.

Growth experiments capture title, hypothesis, success metric, lifecycle and observed results. Completion requires a nonempty result; all updates verify product ownership. No statistical significance or causation is inferred from entered observations. Automated experiment assignments, variant counts, attribution and significance calculations are not implemented. Regression tests cover source validation, evidence labeling, cross-product edits and completion requirements; browser coverage verifies the complete manual workflow.

## Global search and product comparison

The global Search button and Ctrl/Cmd+K open an accessible native dialog. Search indexes saved application names, campaigns, marketing drafts, creative projects/scripts, feedback, research and experiments in the current business state. Results respect the global product filter, rank title-prefix matches first and cap display at 30. Integration credentials, session data and internal notes are not indexed. Selecting a result switches the product and workspace, then focuses a matching heading when available. Esc closes the dialog; no external search or paid API request occurs. Record-level deep links, indexed server pagination and snippets remain planned.

Intelligence now compares manual monthly revenue, expenses and estimated pre-tax profit across products in a table. The comparison explicitly shows all products regardless of the global selector. Products with no records in the period show unavailable rather than zero. Values exclude the separately reconciled RevenueCat ledger; combining overlapping manual/provider sources requires explicit reconciliation. No subscriber figures or attribution are fabricated. Unit and browser regressions cover product scoping, secret-field exclusion, missing data, keyboard opening and navigation.

## Recurring expenses and operating-cost controls

Finance supports product-specific monthly recurring templates with active start/end months. Templates are estimates until explicitly posted into recorded expenses; posting is transactional and idempotent per template/month. No scheduler charges money or creates expenses automatically. Current templates cannot be edited or deleted; create only intentional commitments.

Actual usage costs (hosting, AI, marketing, media, email, software, storage or other) record supplier, invoice reference, optional integer units, USD cents and date. They can belong to a managed product or Prism itself. Duplicate invoice references are rejected within an owner. Avoid entering the same invoice in manual expenses or payout fees as well. Recorded usage is included in provider estimated profit; combined reports include Prism's own costs, while per-product reports do not allocate shared Prism expenses automatically.

Monthly warning budgets compare recorded expenses/usage against entered amounts. The cost report shows totals and exceeded budgets, and product overruns create deduplicated Home alerts when the report is loaded. Raising the budget or reducing recorded totals resolves them on refresh. These are warnings only, not enforceable vendor spending limits. Cost collection remains manual; no provider token metering, invoice sync, scheduled monitoring, tax calculation, shared allocation or statistical anomaly detection is claimed. Prism-only warnings are visible in the report, without a product-associated Home alert.

## Prism AI conversations and guarded text provider

Prism AI is globally accessible without switching workspace. Conversations have an immutable product context (or all products), persistent notes and generated replies. With no provider configuration, only local notes are available and Ask is disabled. The UI does not fabricate an AI reply. Messages are rendered as escaped text, never executable HTML.

The first provider adapter uses the official OpenAI Responses endpoint. Enable only by privately setting OPENAI_API_KEY, PRISM_AI_MODEL, PRISM_AI_INPUT_USD_PER_MILLION, PRISM_AI_OUTPUT_USD_PER_MILLION and PRISM_AI_BUDGET_MICRO_USD (positive integer monthly micro-USD allowance per tenant; 1000000 means USD 1). Rates must match the selected model's current pricing; none are assumed or hardcoded. API billing is separate from consumer ChatGPT subscriptions. No live paid API calls were made during implementation.

Each Ask requires explicit per-request authorization. Only the last eight conversation messages, new message and product name are sent, with a 14KB context limit; business records, notes from other conversations and credentials are not injected. The adapter has no tools, browsing, publishing, email or spending actions. Provider output is untrusted generated advice. Requests disable OpenAI response storage, cap output at 512 tokens, disable redirects and time out after 45 seconds. Provider retention is still governed by its account policies; store=false is not a zero-retention guarantee.

Before calling, Prism reserves a conservative byte-based input/output estimate against the monthly tenant allowance under a transaction and allows only one pending request per tenant. Successful responses record actual input/output tokens and estimated cost from configured rates. Failed/time-out requests retain the reservation because billing may be uncertain; they are not retried automatically. A crashed request can remain pending and block later calls until an operator investigates and reconciles the usage row. No provider billing reconciliation, streaming, voice, automatic tasks, model selector, spend refunds, delete/export/retention UI or multi-provider configuration is implemented yet. The server-wide key is shared across tenants; set provider-level limits as well before multi-tenant public use.

Reference: https://developers.openai.com/api/docs/quickstart. Tests mock provider responses and verify authorization, cost reservation, budget blocking, product isolation, failure accounting and disabled tools/storage. A browser journey verifies persistent local notes with Ask disabled when unconfigured.

## GitHub development visibility expansion

The read-only GitHub connector now obtains releases, up to 20 recently updated open pull requests, the first 30 open issue results (excluding PR records) and 20 recent workflow runs. Product headquarters and Intelligence show source links, draft PR state, workflow status/conclusion and a sampled health summary. This is not a full PR/issue count, test report or deployment-health guarantee. With no workflow records health is unknown; the latest sampled run per workflow determines observed failures/in-progress status. Different branches may contribute to the sample.

All four reads must succeed before the snapshot commits. Existing snapshots remain on provider errors; integration failure alerts identify stale data. Each sync attempt, including failures, has a five-minute cooldown. Repository changes clear previous snapshots. An integration changed during an in-flight sync is rejected before storing old data under the new repository. No PRs, issues or workflows are modified. Public unauthenticated API rate limits are shared by host IP; this connector makes four requests per sync. Private repos, pagination, OAuth, incremental polling and detailed test artifacts remain unfinished.

Official endpoints checked: https://docs.github.com/en/rest/pulls/pulls#list-pull-requests, https://docs.github.com/en/rest/issues/issues#list-repository-issues and https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository. Deterministic tests verify PR/issue separation, provenance, failure handling and sampled workflow health. Live provider checks are separate from CI.

Live adapter verification for this increment: Bmajor1997/Prism returned one open PR, zero issue records and 20 workflow runs through the actual application adapter. No external repository writes occurred. UI regression coverage supplies a labeled test fixture and verifies workflow health/source links and product filtering without relying on GitHub availability in CI.

## Studio image asset library

Studio supports product-scoped static PNG/JPEG/WebP uploads, name/tags, local search, authenticated previews and sanitized WebP downloads. Sharp decodes images server-side with a 16-megapixel input limit, rejects malformed/unsupported/animated content, applies orientation, strips metadata by re-encoding and limits stored dimensions to 2048×2048. Input is capped at 2 MiB; a tenant can store at most 100 assets/50 MiB. Quota checks and database writes are transactional. Original files are not retained.

Images are stored as BLOBs inside tenant SQLite databases and included in database backups. State responses contain only metadata. Authenticated image reads never accept filesystem paths. Optional square (1080×1080), portrait (1080×1920) and landscape (1920×1080) exports use an explicit center crop; inspect results before publishing. Cropping may upscale a small image. No images are sent to AI providers or external storage.

This introduces the locked sharp runtime dependency for decoding and validation; container builds now install production dependencies. Automated tests decode generated images and exports and reject malformed/active image content. A browser journey verifies upload, preview, search and download. Deletion, retention controls, folders, versions, arbitrary crop selection, object storage, video/audio uploads and campaign attachment remain unfinished. High-concurrency public media serving still needs a dedicated processing queue and request rate limits; do not treat the current quota as a complete anti-abuse system.

## Saved workspace settings and notification history

Global Settings saves the business's theme (system/light/dark), compact spacing, optional Home marketing/activity sections and alert-severity visibility. Core Home metrics, revenue chart and application navigation remain foundational. Preferences are server-side in the tenant database, not browser storage; authenticated users of the same business share them. The existing quick theme button is a temporary preview until the next render; save a theme in Settings to persist it.

Global Notifications shows the latest 100 stored alerts, scoped by the selected product, including resolved and dismissed history. Read/unread and dismiss actions persist. Home visibility preferences do not discard history or suppress underlying integration event records. The badge reports active unread, undismissed alerts permitted by saved severity settings. Notification pagination, external push/email delivery and per-user preferences remain unfinished. Browser tests verify settings persistence, preserved core dashboard content and resolved feedback history.

## Shared expense allocation

Finance can allocate each recorded Prism-owned usage invoice across managed products using percentages totaling exactly 100%. Zero-share products are omitted. Allocations are explicitly saved and replace the previous split transactionally; only existing products in the current tenant database can receive shares. Direct product costs cannot be allocated again.

Integer basis points and BigInt intermediate arithmetic avoid floating-point cent multiplication. Remaining cents go by largest fractional remainder with product-ID tie breaking. Splits always sum to the invoice amount. Product cost, budget and provider-profit reports include allocated shares; combined reports continue counting the original invoice exactly once. Cost reports expose the allocation breakdown and remaining unallocated Prism costs. Prism-only budget comparisons use unallocated own costs after distribution. Original invoice ownership/provenance remains intact.

Allocation is a management estimate, not a tax or accounting determination. Changing a split changes historical product reporting for that invoice; versioned allocation approvals, auto-allocation rules and deletion/reversal workflows remain planned. Manual financial comparison tables still show manual entries only and do not silently merge provider/allocated costs.

## Revenue chart ranges and comparisons

Open the interval menu beside Revenue performance to change the chart. Expand Chart data & comparison for prior-period totals and the accessible table. The main revenue chart supports daily, UTC Monday-based weekly, monthly and annual buckets; reporting-month/year presets; custom inclusive ranges; and previous equal-length-period comparisons. Hover/focus titles and an accessible data table expose recorded values. Product filters apply to both periods. Empty periods/buckets show unavailable rather than a zero-value claim. A previous period without records has no calculated delta/percentage; a zero previous value never produces an infinite percentage. Month boundaries include leap years and real month lengths.

Chart controls intentionally affect only the revenue chart; metric cards and other finance controls retain the global reporting month and say so. Data is manual recorded revenue only; provider ledger and manual records are not silently combined. Custom ranges are capped at ten years and 400 buckets; choose a coarser granularity for longer periods. Calendar-year revenue remains actual records, not ARR. Saved date presets, full global custom-period context, provider-source reconciliation and downloadable chart exports remain unfinished.

## Observed subscription lifecycle reporting

Authenticated RevenueCat webhooks and canonical historical imports now maintain production subscription records keyed by product, store and original transaction ID. Renewals do not create extra subscriptions. Newer provider timestamps win over out-of-order events; equal timestamps use event-ID ordering for deterministic convergence. Re-importing already-received events can rebuild lifecycle state without duplicating the financial ledger.

Home metric cards and Products/Finance show observed paying subscriptions, trials, cancellations pending expiry, expired records and billing issues. Counts are current as of server time, not historical snapshots of the selected finance month. A cancellation does not immediately remove access before its recorded expiry; expiration does. Trials, family-shared access, paused and billing-issue states are excluded from paying counts. Missing lifecycle/store/original-transaction/expiry data does not fabricate a subscriber; no observations means unavailable. These are partial webhook observations, not reconciled RevenueCat totals or unique customer counts. A customer with multiple products can contribute multiple subscriptions.

The first implementation covers initial purchases, renewals, cancellations, uncancellations, expirations, billing issues and pauses. Grace periods, refunds/revocations that alter access, transfers, promotional/lifetime products, subscription backfill downloads, churn/retention, MRR/ARR and unique customer matching remain unfinished. No subscriber/customer identifiers are sent to the AI provider. Source semantics checked against https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields. No new live webhook or paid service was activated.

## Email audience and template preparation

Marketing now stores product-scoped contacts, normalized email addresses, up to eight exact-match tags and pending/subscribed/unsubscribed states. New contacts default to pending in the UI. Recording subscribed status requires an explicit consent-source reference. Each change appends an immutable consent-history row. Duplicate email addresses are rejected per product; other products retain independent consent. Status/tag filters preview a segment without scheduling deliveries. The initial tenant audience cap is 1,000 contacts.

Consent is manually recorded evidence, not an automatic verification of permission or deliverability. No messages, test emails or provider API calls occur. Unsubscribed/pending contacts are not treated as subscribed by segmentation. Public unsubscribe links, confirmed opt-in, deletion/retention tools, consent-policy enforcement, delivery reporting, exports and provider synchronization remain unfinished. Do not enter unnecessary personal data; contacts are included in private tenant backups but excluded from AI prompt construction and global search.

Product email templates store plain-text subject/body and can create local email content drafts in the existing approval/calendar workflow. Draft creation checks product ownership, adds no recipients and never sends. HTML rendering, personalization, recipient snapshots, scheduling delivery and Resend integration remain planned. Unit/browser tests cover consent evidence/history, duplicate normalization, product isolation, segmentation and draft creation.

## Creative-to-campaign workflow and revisions

Marketing content can now be edited in place. A meaningful title/body edit saves the previous record as a revision, returns the content to draft and clears scheduling so it must be reviewed again. Saving unchanged text creates no extra revision. The UI lists the latest 100 revision metadata records across the business and can display a product-authorized historical snapshot; restoration is manual copy/edit and creates a fresh draft. Revisions are retained indefinitely until retention tooling is implemented.

Campaigns can attach existing Studio images only from their own product; duplicate attachments do not duplicate links. Links organize material without publishing or changing the original image. Detaching images and attaching video/audio are not yet implemented.

Studio scenes support validated title/narration/duration edits and transactional adjacent up/down movement. Export ordering and duration totals reflect edits. Product checks apply to every scene action. Scene revision history, deletions, media timeline rendering and drag/drop editing remain planned. Automated tests cover revision access, approval invalidation, ordering, boundaries and cross-product attachments.
