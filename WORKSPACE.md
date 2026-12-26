# Prism workspace

## Interface and architecture

The Node server serves a small allowlist of native browser modules. No new services, dependencies, migration or deployment steps are required. The hosted state response includes the authenticated user's email local part for display. The greeting uses its first segment and local browser time. Local token sessions have no personal profile.

- `public/index.html` contains the persistent sidebar, global controls, mobile navigation and native dialogs.
- `public/appearance.js` restores appearance before paint. `public/workspace.js` handles validated hash routes, status labels, headquarters summaries, list filters, board and project controls. See the [design system](DESIGN_SYSTEM.md) for navigation, identity configuration and testing.
- `public/app.js` loads authenticated state, builds product links, scopes records, renders workspace sections, and binds the existing API actions. The section registry supplies workspace navigation. A section's `data-view` lists the views where it belongs, separated by pipes. Switching tabs retains form state. Changing workspace or product rerenders records.
- `public/ui.js` contains escaping, product initials, outline icons, the SVG line and area chart, report details, modal editors and table sorting. Keep untrusted strings escaped or assign them with textContent.
- `public/reporting.js` calculates date buckets and comparisons. The chart breaks at missing records. Prior-period chart deltas use equal day counts. The monthly card compares recorded amounts with the previous calendar month when both have records and the baseline is positive. A current month can be incomplete. Annual revenue covers the selected calendar year. The revenue, cost and profit figures, the revenue chart and the product comparison come from `GET /api/performance`, which uses the same profit statement as Profitability, so each product counts its manual records or RevenueCat, never both. Without recorded revenue, profit is unavailable. Subscription counts cover observed paying subscriptions, which may include multiple subscriptions per person.
- `public/style.css` defines semantic tokens for both palettes, compact spacing and reduced motion. The desktop sidebar collapses to a rail. At 1160 px the metric grid changes to two columns. At 950 px the bottom navigation and More menu take over. Below 751 px Home puts applications ahead of priority activity.

## Workspace coverage

| Area              | Available                                                                                                                                                 | Limitations                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home and Products | Scoped metrics, revenue history, prioritized alerts, product cards, feedback, development, subscriptions and integration health                           | Product initials stand in for logos. No unique customer estimate.                                                                                                                       |
| Marketing         | Campaigns, templates, tracked links, results, asset links, consent, revisions, approvals, local scheduling, approved email and confirmed video publishing | Board and calendar group items by status and day. Email and publishing are off until the operator enables them and the owner connects accounts. Advertising accounts are not connected. |
| Marketing Studio  | Project forms, script preview, asset thumbnails, storyboard ordering, image exports and brand kits                                                        | [Local timeline](STUDIO.md) supports browser video export and audio tracks. Generated media is unavailable.                                                                             |
| Intelligence      | Goals, executive briefings, revenue, product comparison, user behavior, health signals, releases, feedback trends, research and experiments               | Comparison intentionally includes all products. Reports need a connected analytics source. Native crash and performance reports are unavailable.                                        |
| Finance           | Profit statement, forecasts, scenarios, imports, bank reconciliation, subscriptions, ledger, recurring costs, budgets, allocation and provider reports    | Revenue and expenses share entry controls and have separate filtered tables. Allocation is business-wide. Technical report values retain API units, including cents.                    |
| Integrations      | RevenueCat webhook, GitHub and Firebase controls, health and last observed activity                                                                       | Planned services have no actions. Webhook activity alone cannot certify current connectivity.                                                                                           |

## Verification and captures

Use Node 24 and the local setup in the README. Run the following from the repository root.

```sh
npm ci --ignore-scripts
npx playwright install chromium
npm run format:check
npm run lint
npm run build
npm run test:coverage
npm audit --audit-level=high
npm run test:browser
```

Playwright starts the server against a temporary database. The dashboard test intercepts the state endpoint inside its own browser context and labels the resulting screenshots as demo data. No sample transactions or notifications ship in the browser bundle. The before and after columns show separate empty local databases. The last column uses synthetic data for visual checks.

| Viewport    | Before                             | After                             | Populated example                                               |
| ----------- | ---------------------------------- | --------------------------------- | --------------------------------------------------------------- |
| 1440 × 900  | [Original](screens/before1440.png) | [Redesign](screens/after1440.png) | [Dark](screens/demo-1440.png) · [Light](screens/demo-light.png) |
| 1920 × 1080 | [Original](screens/before1920.png) | [Redesign](screens/after1920.png) | [Dark](screens/demo-1920.png)                                   |
| 768 × 1024  | [Original](screens/before768.png)  | [Redesign](screens/after768.png)  | [Tablet](screens/demo-768.png)                                  |
| 390 × 844   | [Original](screens/before390.png)  | [Redesign](screens/after390.png)  | [Phone](screens/demo-390.png)                                   |

The [1188 × 796 capture](screens/demo-1188.png) matches the inner workspace dimensions of the supplied Prism image. Compare the four metric cards, the two-column revenue and activity row, and the three headquarters cards. The dashboard keeps alert times, an accessible comparison table, and an explicit label for observed paying subscriptions. The shell fills the browser viewport. The outer device frame and phone controls in the reference are excluded.

The chart plots recorded buckets. Its dates, scale, and curve follow the selected ledger. Missing growth comparisons stay unavailable. The screenshots use Chromium and do not establish native device compatibility. The application remains a browser frontend.

Studio is a nested Marketing view. Old Studio URLs normalize to `#page=Marketing&section=Marketing+Studio&tool=Asset+library` on unlock. The Products shortcut replaces chat on mobile. Campaign attachments are under Campaigns. Previously captured assistant screens are historical only.

### Email template editing

Open Marketing → Email marketing. Choose **New template** or **Edit template**. Expand **Preview email** to inspect formatted copy, plain text or the escaped HTML body. Try `{{name}}` with a sample name. The sample is local to the dialog and is never saved or assigned to a recipient. HTML typed into the body is literal text. Drafts retain placeholders.

Saving changes updates this product’s template. Existing drafts and approved content retain their previous text. An edit based on a superseded version is rejected. Copy any unsaved text before refreshing to reconcile with the latest template. Sending, recipient substitution and delivery tracking remain unavailable.
