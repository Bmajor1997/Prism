# Read-only discovery

The account directory uses migration 20 in the current tenant database. It is independent of the existing webhook receipt ledger, Firebase metadata and public repository sync. A listing never inserts revenue, sends email or authorizes publishing.

The authenticated provider-account POST supports connect, map, unmap, sync, rotate and disconnect. The server owns endpoint selection. Account IDs are random. AES-GCM credential context includes account ID and provider. The state response uses a column allowlist. Resource IDs are unique within accounts and links are unique by account, scope and resource. The empty scope means the business. Membership never sums reports across links.

Each account has a durable next due time. A single worker claims one directory at a time with a 60-second lease, a random claim and a 45-second request budget. Startup resumes due work. A claim and revision check prevents late successes or failures from affecting replaced accounts. A failed discovery leaves the last successful listing intact. A completed listing marks missing resources unavailable. Manually refresh to see progress. There is no external queue service.

Limits include 20 accounts per tenant, 50 items per page, ten pages per discovery and 4 MiB per response. Redirects are rejected. Pagination reconstructs a request to the fixed host. Network failures retry with backoff before returning to the configured interval. Permission failures wait for the next interval. Quota headers are informational. The worker scans up to ten tenants per tick. This is a small-workspace implementation. Additional work includes incremental report ingestion, provider-specific backoff and revocation, long-running tenant scheduling, notification integration, credential-vault rotation and OAuth renewal. See [owner setup](OWNER.md) and [tracker](IMPLEMENTATION.md).

### Mapped account notifications

Discovery failures, unavailable mapped resources and discovery overdue by two reporting intervals appear in notification history, once per account and explicitly assigned product. Overdue checks run when loading the workspace. The worker records discovery results and alerts together. Repeated identical failures preserve dismissal. A newly critical credential or permission problem reopens a dismissed warning. Recovery or unlinking resolves the alert. Choose **Manage accounts** in notification history to investigate. Business-only and unmapped accounts show health in Integrations, since notification records require a product. No alerts are sent externally.

### Authenticated GitHub development samples

Migration 22 adds a product-to-repository binding referencing the existing directory mapping. A business-wide mapping alone never grants product access. Selecting a mapped repository explicitly authorizes manual sample reads. Removing the mapping, rotating or disconnecting the account clears dependent development records. Snapshots are local business data and remain visible on failed sync until replaced or unlinked. Removing provider permissions alone cannot recall prior local copies. Unlink in Prism before removing access at GitHub. A restarted process can retry after cooldown. Request identifiers prevent late failures or successes from replacing a newer assignment.

### Discovery jobs

In Integrations → Accounts, refresh status and open Discovery history. Each account keeps its last 20 attempts with start time, duration, resource count or a fixed diagnostic. The history is specific to the credential revision. Reconnection clears history and mappings. Disconnect removes history. These jobs only refresh the provider directory.

Cancel discovery invalidates the exact running claim and asks the local process to abort the network read. A different worker cannot commit the cancelled result. Cancellation leaves the previous inventory intact and schedules the next normal run. A worker resuming an expired claim records the previous attempt as interrupted. Save interval changes future discovery timing without clearing a failure cooldown. Sync now remains subject to the five-minute cooldown and rate-limit backoff. Provider throttling responses extend the next attempt using Retry-After and GitHub reset headers, bounded at one day.

### Scheduled repository samples

Migration 25 stores the interval beside the existing development request ID. The directory worker gives due discovery priority, then checks mapped GitHub repositories in order of oldest attempt. Selection and claim share a SQLite write transaction. An interrupted sample becomes eligible after its interval. The clock starts at the last attempt, including manual requests and failures. A missing resource or discovery error pauses scheduled reads until recovery. The existing identity checks and request IDs protect cache writes. These are bounded samples of recent activity. They cannot establish complete historical counts or test coverage.

### Shared GitHub cooldown

Migration 26 stores the GitHub reset deadline per connected account. Discovery and mapped repository reads share it, including manual requests and products using the same account. Authenticated collections are read sequentially to stop after exhaustion. A 429, a 403 with Retry-After or a zero remaining count pauses further requests. Prism uses the later applicable retry or reset time, capped at 24 hours, with a 15-minute fallback. A valid final discovery page still commits. Rotating credentials clears the old deadline. This guard cannot coordinate other tools, separate account records or requests already in flight.

### Development notifications

Successful snapshots record critical GitHub workflow failures by product and run. Success on that same run resolves the alert. Missing runs provide no recovery evidence. Repeated observations preserve dismissal and read status. The first release sample seeds history silently. Subsequent samples announce newly seen releases published since the previous snapshot, with five minutes of overlap for timing differences. Delayed or older releases and runs outside the sampled pages may be missed. Open the product's Development section for details. Notifications omit repository names, URLs and provider titles. Replacing or unlinking a repository retires active alerts while preserving the generic history.

### Firebase Management API

Discovery requests at most ten 100-project pages with one 15-second deadline. The cursor is a parameter on the fixed Google endpoint. Only active project identifiers and labels return to the browser. Each saved credential has a revision derived from its randomized sealed value. Removal checks this revision and the product and project, preventing stale disconnects after replacement. The original manual metadata sync continues to check that its credential is current before writing.

### PostHog aggregate reports

Migration 27 links monthly counts to the exact account, assignment and project with cascading removal. The fixed regional query uses a half-open UTC interval ending at the next month or request time. Active people are distinct person IDs across all events. Page views count $pageview. No individual events, raw results or identity fields are stored. Empty or invalid responses retain prior counts. Unmapping fences late responses. Reports stay separate from other analytics sources. Cohorts, retention, funnels, flags, and replay remain outstanding.

### Google authorization lifecycle

A signed-in browser initiates a ten-minute, single-use state bound to its opaque session digest and exact redirect. Starting again invalidates that session’s previous attempt. The server holds encrypted client configuration and the PKCE verifier in a bounded process-local map. Restarting during consent requires a new attempt. Deploy a single application process as for the SQLite worker. The callback strips its query immediately, posts the code to the same origin under the existing strict cookie policy and never embeds provider values in HTML. The authorization code is exchanged only at Google's fixed token endpoint. Do not log callback queries or POST bodies.

The server checks the scope and session again before storing an encrypted grant scoped to a new account. The worker refreshes near expiry and conditions writes on the current lease and revision. Directory discovery uses the existing bounded Firebase list adapter. No generic key upload or rotation is accepted for Google grants. Authorization and renewal tests use synthetic grants. Google revocation requires separate confirmation. Reconnect without removing mappings remains outstanding.

### Additional Google directories

Each grant uses one service and its own required read scope. GA4 account summaries and Cloud project search use fixed endpoints with bounded page tokens. Only active Cloud projects are offered. Search Console lists authorized sites with their permission level, omits unverified entries and uses a digest of the exact site identifier as the mapping key. Provider URLs never become outbound destinations. Collection stops at ten pages or 1,000 resources per account. This supports product and shared assignment only. These directories do not run analytics or write financial entries.

### Monthly provider activity

Migration 28 generalizes the PostHog monthly table without deleting existing reports. The authenticated server chooses the report family and validates the mapping before applying the provider credential. GA4 runReport reads active users, sessions, engaged sessions, screen and page views, events and key events in property time. Search Analytics returns final web-search clicks, impressions, CTR and average position in Pacific time. The current month may be incomplete. Search Console data can lag several days. Counts remain separate and carry no implied revenue attribution. A missing row, invalid count, or thresholded GA4 result leaves the last successful snapshot intact.

Manual and opt-in scheduled refreshes share one account budget. Dimensions, historical comparisons and live verification remain outstanding. Restore the previous database snapshot before downgrading past the table rename.

### Google revocation

The owner can revoke Google access with an authenticated same-origin POST separate from local disconnect. Prism checks the saved account revision and confirmation, then submits the refresh token as a form body to the fixed HTTPS revocation endpoint. It suppresses duplicate in-process attempts. Only a confirmed HTTP 200 triggers local disconnect. Timeouts or provider errors leave local records in place and require checking Google. No automated retry runs. Other authorizations for the same user and Google developer project may be affected.

### Automatic monthly activity

Migration 29 associates each schedule with an existing product or business mapping. The server worker processes one eligible report after checking discovery and repository jobs. The next eligible date is reserved in the same transaction as the monthly report claim. Daily or weekly consent expires after 30 days. Missed intervals are not replayed. A run normally reads the current UTC month. Once a month has been over for three days, the next run re-reads it if its last attempt was earlier, so final counts replace partial ones without an extra query. Search Console has no final rows in the first three days of a month, so those runs read the previous month. An interrupted read is reported as unknown. An interrupted read waits until the next reserved interval, avoiding automatic duplicate consumption after ambiguous outcomes. The account cooldown also applies to manual refresh. Removing the mapping removes the schedule and any pending cache write. A stopped schedule prevents future queries but an in-flight request can still finish.
