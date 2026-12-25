// The server and the browser judge saved reports by the same rules.
const day = 86400000;
export const denied = (error) =>
  /permission|access|reconnect|denied|expired/i.test(error);
// `end` is when the month ends. Late data arrives for about three days after.
export function freshness({ synced, end, schedule, now }) {
  if (synced >= end + 3 * day)
    return ["Final", "good", "Read after the month's data was complete."];
  if (now >= end + 3 * day)
    return ["Not final", "warn", "Read before the month's last data arrived."];
  if (schedule && schedule.expires <= now)
    return [
      "Approval expired",
      "warn",
      "Automatic refresh stopped when its 30 days ended.",
    ];
  if (schedule && schedule.due < now - day)
    return [
      "Delayed",
      "warn",
      "The automatic refresh is more than a day late.",
    ];
  if (!schedule && synced < now - 7 * day)
    return [
      "Out of date",
      "warn",
      "Last read more than a week ago, and no automatic refresh is set.",
    ];
  return ["Up to date", "good", ""];
}
