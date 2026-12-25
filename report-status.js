import { monthEnd } from "./money.js";
import { details, sourceKey, sources } from "./provider-details.js";
import { day, field } from "./view-kit.js";

const length = 86400000;
export const providerNames = {
  posthog: "PostHog",
  posthogEU: "PostHog EU",
  googleAnalytics: "Google Analytics",
  googleSearch: "Search Console",
  revenuecat: "RevenueCat",
};
const denied = /permission|access|reconnect|denied|expired/i;

// One status for each connected source, taken only from saved records. The
// first rule that applies is the most useful thing to know.
function statusOf({ source, account, job, schedule, saved, month, now }) {
  const rows = Object.values(saved);
  const good = rows.filter((r) => r.data),
    failed = rows.filter((r) => r.error);
  const synced = Math.max(0, ...good.map((r) => r.synced ?? 0)) || null;
  // Late data arrives for about three days after a month ends.
  const settled = monthEnd(month) + 3 * length;
  const oldest = Math.min(...good.map((r) => r.synced ?? 0));
  const kept = good.length ? " The last good report is still shown." : "";
  const is = (text, tone, reason, action) => ({
    status: [text, tone],
    reason,
    action,
    synced,
  });
  if (!source.available)
    return is(
      "Unavailable",
      "bad",
      "The provider no longer lists this resource." + kept,
      "integrations",
    );
  if (source.account_error)
    return is(
      denied.test(source.account_error) ? "Missing permission" : "Failed",
      "bad",
      source.account_error + kept,
      "integrations",
    );
  if (job)
    return is(
      account.blocked_until > now || account.query_after > now + length / 24
        ? "Paused"
        : "Refreshing",
      "accent",
      account.query_after > now
        ? "Waiting for the provider's limit before the next request."
        : JSON.parse(job.pending).length + " reports are still waiting.",
    );
  if (failed.length && !good.length)
    return is(
      failed.every((r) => denied.test(r.error))
        ? "Missing permission"
        : "Failed",
      "bad",
      failed[0].error,
      failed.every((r) => denied.test(r.error)) ? "integrations" : "refresh",
    );
  if (failed.length)
    return is(
      "Partial",
      "warn",
      `${failed.length} of ${rows.length} reports could not be read.${kept}`,
      failed.some((r) => denied.test(r.error)) ? "integrations" : "refresh",
    );
  if (!good.length)
    return is(
      "Not loaded",
      "neutral",
      "Nothing is saved for this month yet.",
      "refresh",
    );
  if (oldest >= settled)
    return is("Final", "good", "Read after the month's data was complete.");
  if (now >= settled)
    return is(
      "Not final",
      "warn",
      "Read before the month's last data arrived.",
      "refresh",
    );
  if (schedule && schedule.expires <= now)
    return is(
      "Approval expired",
      "warn",
      "Automatic refresh stopped when its 30 days ended.",
      "schedule",
    );
  if (schedule && schedule.due < now - length)
    return is(
      "Delayed",
      "warn",
      "The automatic refresh is more than a day late.",
      "refresh",
    );
  if (!schedule && synced < now - 7 * length)
    return is(
      "Out of date",
      "warn",
      "Last read more than a week ago, and no automatic refresh is set.",
      "schedule",
    );
  return is("Up to date", "good", "");
}
export function sourceStatus(db, product, month, providers, now) {
  return sources(db, product)
    .filter((s) => providers.includes(s.provider))
    .map((source) => {
      const key = [source.account, source.scope, source.resource];
      const one = (sql) => db.prepare(sql).get(...key);
      const account = db
        .prepare(
          "SELECT blocked_until,query_after FROM provider_accounts WHERE id=?",
        )
        .get(source.account);
      const schedule = one(
        "SELECT * FROM detail_schedules WHERE account=? AND scope=? AND resource=?",
      );
      const job = one(
        "SELECT * FROM detail_jobs WHERE account=? AND scope=? AND resource=? AND finished IS NULL",
      );
      const saved = details(db, source, month);
      const { status, reason, action, synced } = statusOf({
        source,
        account,
        job,
        schedule,
        saved,
        month,
        now,
      });
      const running = schedule && schedule.expires > now;
      const usable = source.available && !source.account_error;
      const name = providerNames[source.provider] + " · " + source.name;
      const preset = { source: sourceKey(source) };
      return {
        name: source.name,
        provider: providerNames[source.provider],
        status,
        reason,
        facts: [
          ["Last successful update", synced, "date"],
          [
            "Data covers through",
            synced ? day(Math.min(synced, monthEnd(month) - 1)) : null,
            "day",
          ],
          [
            "Next refresh",
            !running || !usable
              ? "Not scheduled"
              : schedule.due >= schedule.expires
                ? "None before the approval ends"
                : Math.max(schedule.due, now),
            typeof schedule?.due === "number" &&
            running &&
            usable &&
            schedule.due < schedule.expires
              ? "date"
              : "text",
          ],
          [
            "Automatic refresh",
            running
              ? (schedule.days === 1 ? "Daily" : "Weekly") +
                ", approved until " +
                day(schedule.expires)
              : schedule
                ? "Approval ended " + day(schedule.expires)
                : "Off",
          ],
        ],
        actions: [
          usable &&
            !job && [
              "source-refresh",
              { ...preset, title: "Refresh " + name },
              "Refresh now",
            ],
          usable && [
            "source-schedule",
            {
              ...preset,
              interval: String(schedule?.days ?? 7),
              title: "Automatic refresh for " + name,
            },
            running
              ? "Change or renew"
              : schedule
                ? "Renew approval"
                : "Refresh automatically",
          ],
          (schedule || job) && [
            "source-stop",
            { ...preset, title: "Stop refreshing " + name },
            "Stop",
          ],
        ].filter(Boolean),
        go:
          action === "integrations"
            ? ["Check the connection", "Integrations", "", ""]
            : null,
      };
    });
}
// The forms behind the buttons of each source.
export function sourceForms(month) {
  const source = { name: "source", type: "hidden", value: "" };
  return [
    {
      key: "source-refresh",
      row: true,
      action: "details-refresh",
      title: "Refresh detailed reports",
      submit: "Queue refresh",
      fields: [
        source,
        field("month", "Month", "month", { value: month }),
        field("confirm", "Send these aggregate read-only queries", "checkbox", {
          value: "aggregate",
        }),
      ],
      note: "Each refresh sends one query per section. Queries can count toward your provider plan.",
    },
    {
      key: "source-schedule",
      row: true,
      action: "details-schedule",
      title: "Automatic detailed refresh",
      submit: "Approve for 30 days",
      fields: [
        source,
        field("interval", "Frequency", "select", {
          options: [
            ["7", "Weekly"],
            ["1", "Daily"],
          ],
        }),
        field(
          "confirm",
          "Authorize recurring queries for 30 days",
          "checkbox",
          { value: "authorize-30-days" },
        ),
      ],
      note: "It reads the current month. After a month ends, one more run reads its final figures. Queries can count toward your provider plan.",
    },
    {
      key: "source-stop",
      row: true,
      danger: true,
      action: "details-schedule",
      title: "Stop automatic refresh",
      submit: "Stop refreshing",
      fields: [source, { name: "interval", type: "hidden", value: "stop" }],
      note: "A refresh that is waiting is cancelled. Saved reports stay.",
    },
  ];
}
export const sourceBlock = (items, group, title = "Data sources") => ({
  type: "sources",
  group,
  title,
  items,
});
