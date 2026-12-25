# Goals and executive briefings

Both use records Prism already holds. They need no paid service, artificial intelligence or extra account.

## Goals

Open Intelligence → Goals. A goal belongs to one product or the whole business and has a target, a start date and either one target date or a monthly, quarterly or annual repeat. The Overview shows up to four goals once any exist.

Each goal is a card with its current value, target, status and time left. For a total or a level the bar shows progress to the target, and the mark shows how much time has passed. For a limit such as costs or churn the bar shows the measured value and the mark shows the highest allowed value. Details hold the baseline, the forecast and earlier results. Filter the cards to goals that are behind, achieved or archived. Edit, archive, restore and record values from the card.

Measures come from the shared metric list in `metrics.js`: revenue, recurring revenue, profit, margin, costs, subscriptions, growth, retention, churn, acquisition cost, conversions, stability and use. A custom measure takes values the owner records.

- **Totals**, such as revenue, add whole calendar months in the period. A target date within a month counts until that month ends. A month with costs and no sales lowers a profit total.
- **Levels**, such as recurring revenue, move from a baseline to the target. The baseline defaults to the month before the start. A repeating goal without its own baseline uses the month before each period.
- **Limits**, such as costs, show how much of the target is used and are judged when the period ends.
- **Rates**, such as churn, use the last finished month. A month in progress never counts as achieved. Limits, rates and measures where lower is better are judged only when the period ends.

On track means progress is at least the share of time passed. Missing data shows Unavailable, never zero. Forecasts sit in their own table, repeat the average pace so far and need 14 days.

Results are saved when a target is reached and when a period ends. They accept late records for 35 days and then stay fixed. Changing a target keeps earlier results and the target they had. Extending a target date adds a second result. Archiving keeps all history.

## Briefings

Open Intelligence → Briefings. Generate one at any time or schedule daily, weekly, monthly, quarterly and annual briefings with a scope, delivery hour, time zone and sections. Each scope and frequency has one schedule.

A briefing opens with a short written summary and headline figures, then good news, what needs attention, and the records behind them. Archive lists saved briefings by frequency, product, dates and read state. Schedules shows when each schedule runs next and any failure that will be retried. The newest unread briefing is linked under the greeting on the Overview.

Findings come from fixed rules that compare recorded figures. Each states its evidence and links to the report behind it, for the month it covers. Goals are read for the briefing's own period. A goal that ended earlier is not repeated. They never state a cause. Every briefing lists missing information and the age of its sources.

The server checks schedules every minute. Hosted workspaces take turns, five each minute. Saving a briefing and moving its schedule forward happen together, so a restart neither loses nor repeats one. A late briefing covers the period it was due for. After downtime only the latest one is written. Changing a schedule keeps a briefing that is already due. Generate earlier periods manually. A failure is shown on the schedule and tried again after 15 minutes.

Briefings stay in Prism until deleted and appear in notifications. They are not emailed.

## Verification status

Calculations, time zones, daylight saving, recovery and duplicates are tested with fixtures. No live provider data has been used.
