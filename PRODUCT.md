# Product intelligence

## Detailed provider reports

Assign a PostHog project, GA4 property, Search Console site or RevenueCat project to a product under Integrations → Accounts. Then open the product's Analytics or Subscriptions tab and use Refresh now under Data sources. The background worker runs the sections one at a time and saves each separately.

| Provider       | Sections                                                                                                                                                          | Read access needed                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| PostHog        | Active people, sessions, duration, events, funnel, daily, weekly and monthly retention, first-touch acquisition, places, errors, flags, experiments, replay links | `query:read`, plus `feature_flag:read`, `experiment:read` and `session_recording:read` for those lists |
| GA4            | Active users, daily activity, events, channels, campaigns, landing pages, countries, devices                                                                      | Analytics read-only                                                                                    |
| Search Console | Daily activity, queries, pages, countries, devices                                                                                                                | Search Console read-only                                                                               |
| RevenueCat     | Current overview, and twelve months of MRR, active and new subscriptions, churn, revenue, refunds and trial conversion                                            | `charts_metrics:overview:read`, `charts_metrics:charts:read`                                           |

A missing permission affects only its own section. Requests are read-only and use fixed provider hosts. PostHog queries can count toward the provider plan, so each refresh and each 30-day automatic schedule needs confirmation.

A section leaves the queue before its request is sent. A restart can skip a section but cannot repeat a query. Rate limits pause the job until the provider's stated time. When a provider is unavailable, a section is tried up to three times, 15 minutes apart. An automatic schedule reads each finished month once more after the third day. Stopping a schedule also cancels its waiting refresh. Flags, experiments, replays and the RevenueCat overview have no history, so only the current month includes them. A failed or empty refresh keeps the last valid report and shows the reason. Unassigning the source deletes its saved reports.

Each source shows one status, taken from saved records in `report-status.js`: Up to date, Refreshing, Paused, Partial, Final, Not final, Delayed, Out of date, Approval expired, Missing permission, Failed, Unavailable or Not loaded. It also shows the last successful update, how far the data reaches, the next refresh and when the approval ends. A month is Final when it was read after the third day of the next month. A schedule can be changed, renewed or stopped. There is no separate pause.

Charts read one source at a time, so people counted by two providers are never added.

RevenueCat charts are aggregates. Prism does not request customer records. Provider charts appear beside webhook metrics and are never added to them.

## Event names

Each product maps its own funnel steps and features under Set event names. Steps can be added, removed and moved, and each event says whether it was observed this month. Names are sent as bound query values. The report marks each name as observed or not observed. Funnel steps must happen in order within 14 days and inside the month. The final step counts as the conversion. After the steps change, earlier reports are marked and no longer count as conversions until they are refreshed. Without a funnel, conversions are GA4 key events.

## Releases, health and feedback

- Release comparison shows revenue, new subscriptions and bug reports for 14 days before and after each release. It shows timing, not cause.
- Blockers are sampled open issues with a blocking, critical, urgent, P0 or SEV label.
- Health groups observed signals by stability, development activity, critical issues, feedback, subscriptions and analytics availability. There is no score, and an unavailable signal is not treated as healthy.
- Reviews import from CSV with `id`, `date`, `rating`, `title`, `body` and optional `version`. Other columns, such as reviewer names, are ignored. The App Store and Google Play are not connected.
- Recurring topics count two-word phrases across three or more items from the last 90 days.

## Verification status

Requests and responses are tested with fixtures. No live provider account has been used. The RevenueCat request format was checked against API types generated from its OpenAPI document. PostHog functions were checked against its public source.
