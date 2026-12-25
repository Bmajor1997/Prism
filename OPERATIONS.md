# Operations and assurance

## Staging and rollback

Use Node 24 locally with the loopback token described in README. Production requires hosted mode. Supply the exact HTTPS origin without a trailing slash, a securely generated 32-byte hexadecimal vault key, and a registration invitation through private secret injection. Keep the key outside the data volume in separate protected recovery storage. Never include it in images or logs.

1. Before changing versions, stop writes and use the offline backup and isolated restoration procedure in README. Record the deployed image digest and verify the restored data with the original vault key. Keep the source volume intact.
2. Build with Docker BuildKit. Use a separate staging network and persistent volume mounted at /data owned by the container node user. Never expose port 4310 publicly. The Dockerfile defaults to hosted production. Use the service name prism and the supplied Caddyfile. Point PRISM_DOMAIN at an authorized DNS name. Persist Caddy certificate storage, restrict inbound traffic to the proxy and list only its actual fixed IP in PRISM_TRUSTED_PROXY_IPS. If upstream proxy variables are configured, exempt the internal prism hostname. Use a different key and synthetic data for staging.
3. Probe /livez for process availability and /readyz for identity and workspace schema access. Expect HTTP 204. These checks do not test every tenant database or external provider. Monitor response status, disk space, backup age and shutdown errors. Send SIGTERM to drain HTTP connections. Keep logs free of request payloads, authorization headers and webhook URLs.
4. Verify the certificate and authentication boundary with PRISM_VERIFY_ORIGIN and scripts/verify-https.js only after authorized deployment. For rollback stop writes, preserve the failed volume for reconciliation, restore the pre-migration snapshot to a new volume and restart the previous digest with the corresponding vault key. Revalidate totals, sessions and provider mappings before reopening traffic.

## Checks

Run bash scripts/smoke-container.sh with Docker on Linux. It builds the locked production image, runs non-root behind Caddy over an internal HTTP network with disposable storage, checks authorization and CSP, shuts down and restarts against the volume. PRISM_BUILD_CA may point to a trusted public CA bundle for BuildKit when required. No certificate validation is disabled. This smoke test does not provision DNS, publicly trusted TLS, hosting or provider credentials.

CI runs on PRs, merge groups, main pushes, version tags, manual requests and weekly. Required assurance aggregates Windows and Linux, security tooling, local CodeQL analysis, production smoke, Chromium including the ten-viewport gallery, and targeted Firefox and WebKit navigation tests. Separate browser invocations avoid silently selecting only the last engine. Coverage excludes test files and requires observed line coverage for the spawned server, finance and security modules. Static analysis fails on missing reports, high severity or error findings. Review lower severity findings in the seven-day SARIF artifact. Chromium evidence remains available for fourteen days. A compressed 64 KiB budget covers the initial static shell. Test physical devices and screen readers separately before release.

## Encrypted offline backup and recovery

Provision PRISM_BACKUP_KEY as a separate randomly generated 32-byte lowercase hex key through the private operator environment. Never use the service credential vault key for this purpose. Keep both keys separately recoverable. Run on a private machine with encrypted local temporary storage, sufficient free space for the complete database set and two working copies, and a protected pre-existing parent directory at the destination. Stop all Prism writers and close SQLite connections. The flag confirms operator coordination. It does not stop services.

```sh
node scripts/backup.js encrypt data /private/backups/prism-new --server-stopped
node scripts/backup.js decrypt /private/backups/prism-new /private/recovery/prism-test --server-stopped
```

Encryption uses a new per-backup data key and authenticated per-file streams. The separately authenticated inventory wraps the data key and is written last. The encrypt command automatically runs a throwaway restore and integrity check. Only treat a successful exit and verification message as a usable backup. Partial directories from failures are never reused. Decryption authenticates before copying from private scratch storage. Plain SQLite staging files are removed after normal completion or handled failures. After a crash check the protected temporary filesystem for leftover staging directories before returning it to service.

Use the same vault key on the restored instance. Verify account login, credential readability, product ownership, ledger cents and reconciliation in isolation. Block external access and outbound provider traffic during a recovery drill. Never replace live data with the drill copy. The recovery check cannot recover a lost encryption or vault key.

Before a restored copy replaces live data, unset PRISM_EMAIL_DELIVERY and PRISM_SOCIAL_PUBLISHING. Restored queues can repeat email and posts sent after the backup, and later opt-outs are missing. Reconcile both with the providers first. See EMAIL.md and PUBLISHING.md.

## Scheduled online recovery checks

For regular recovery points on a single machine, run `node scripts/scheduled-backup.js` with Node 24 and the following private environment. Do not run the scheduler inside the web request process.

- Set PRISM_DATA_DIR to the live local directory containing prism.sqlite and identity.sqlite.
- Set PRISM_BACKUP_DIR to a separate pre-created, private directory on a local filesystem supporting SQLite locks and atomic rename. Use an absolute path outside the source and a dedicated destination per instance. Restrict both directories to the service account.
- Supply PRISM_BACKUP_KEY as above. Keep the vault key separate and offline for recovery. The scheduler never needs the vault key.
- Reserve private temporary space for at least three times the database size plus WAL growth, and additional archive space. Temporary databases are plaintext. Use encrypted local storage and monitor space before enabling a timer.

The scheduler uses SQLite online backup, including committed WAL contents, with a separate consistent snapshot per database. It rejects changes detected in the identity database or database file inventory during copying. Writes across tenant databases do not share one timestamp. Use the offline procedure before deployments or whenever a single coordinated cut is required. Retry a busy or changed inventory at a quieter time.

A SQLite lock prevents overlapping jobs per backup directory. Only after an isolated decrypt, hash and integrity check does the worker rename its hidden pending directory to a unique prism- archive and report verified success. Use the offline decrypt command above with that archive. A killed job releases the lock. Check for leftover private scratch directories and incomplete .pending- archives after failure. Never restore from pending directories. Monitor nonzero exits and the age of the last verified archive. No archive is automatically deleted. Review retention manually after successful isolated restore drills and keep an off-machine copy.

### Optional Linux timer

Review deploy/prism-backup.service and deploy/prism-backup.timer. Adjust the unprivileged account, working directory, absolute Node path and environment file to match your installation. Create /etc/prism/backup.env with the three values above, owner root, mode 0600. Install the reviewed units under /etc/systemd/system. Run systemd-analyze verify on both installed paths and systemctl daemon-reload. Test systemctl start prism-backup.service and inspect journalctl -u prism-backup.service for verified success. Perform an isolated restore before enabling systemctl enable --now prism-backup.timer. The timer runs daily at 03:00 UTC with up to ten minutes of jitter and catches up missed runs. Stop future runs with systemctl disable --now prism-backup.timer. Other schedulers can run the same Node command with an execution timeout and private environment. No scheduler is enabled by default.

## Scheduled financial entries

Migration 23 creates an empty schedule table. Existing templates stay manual. A running server posts only explicitly enabled templates. Database or storage errors are logged without financial details. The failed month remains due for retry. Check free space, database integrity and audit records before intervening. A restored database includes authorizations as of its snapshot. Keep the server stopped during recovery inspection. Before starting a recovered instance, reconcile missed manual posts and cancellations recorded after the backup. Running a restored server can catch up scheduled entries on that copy.

## Session security and API budgets

Settings → Session security signs out other active browser sessions for the current hosted account or local workspace. A browser cookie and matching origin are required. Bearer tokens remain valid. Rotate the local deployment token separately if compromised. Previously loaded data may remain visible until the next authenticated request.

The authenticated workspace API shares a per-process 60-second window across sessions. The limits are 600 GETs and 120 other requests per workspace, with HTTP 429 and Retry-After on exhaustion. Sign-out stays available. Authentication throttling, webhooks and health endpoints are separate. A restart resets the in-memory budget. Coordinate limits upstream before running multiple replicas.
