import { digest } from "./security.js";
import { monthStart, monthEnd, shiftMonth, ratio } from "./money.js";
const day = 86400000;
const types = new Set([
  "INITIAL_PURCHASE",
  "RENEWAL",
  "CANCELLATION",
  "UNCANCELLATION",
  "EXPIRATION",
  "BILLING_ISSUE",
  "SUBSCRIPTION_PAUSED",
  "SUBSCRIPTION_EXTENDED",
  "PRODUCT_CHANGE",
  "REFUND_REVERSED",
]);
const time = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
const text = (v, max) =>
  typeof v === "string" && v && v.length <= max ? v : null;

// Append-only provider history. Customer identifiers are stored as digests so
// reports can count distinct customers without holding their identity.
export function recordLifecycle(db, product, e) {
  const at = time(e.event_timestamp_ms ?? e.purchased_at_ms);
  const store = text(e.store, 100),
    original = text(e.original_transaction_id, 300),
    plan = text(e.product_id, 300);
  if (
    e.environment !== "PRODUCTION" ||
    !types.has(e.type) ||
    !text(e.id, 200) ||
    at === null ||
    !store ||
    !original ||
    !plan
  )
    return;
  const customer = text(e.original_app_user_id ?? e.app_user_id, 500);
  db.prepare(
    "INSERT OR IGNORE INTO subscription_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    product,
    e.id,
    e.type,
    at,
    store,
    original,
    customer && digest(product + "\0" + customer),
    plan,
    text(e.new_product_id, 300),
    text(e.period_type, 30),
    Number.isFinite(e.price) ? Math.round(Math.abs(e.price) * 100) : null,
    time(e.purchased_at_ms),
    time(e.expiration_at_ms),
    /^[A-Z]{2}$/.test(e.country_code) ? e.country_code : null,
    text(e.cancel_reason ?? e.expiration_reason, 60),
    Number(e.is_family_share === true),
    Array.isArray(e.entitlement_ids)
      ? JSON.stringify(
          e.entitlement_ids.filter((id) => text(id, 100)).slice(0, 20),
        )
      : null,
    time(e.grace_period_expiration_at_ms),
  );
}

export function planLength(start, end) {
  const days = (end - start) / day;
  if (days >= 6 && days <= 8) return ["Weekly", 365.25 / 12 / 7];
  if (days >= 27 && days <= 32) return ["Monthly", 1];
  if (days >= 88 && days <= 94) return ["Quarterly", 1 / 3];
  if (days >= 179 && days <= 187) return ["Six months", 1 / 6];
  if (days >= 360 && days <= 372) return ["Annual", 1 / 12];
  return ["Other", 365.25 / 12 / Math.max(days, 1)];
}

// Rebuild paid access from events in provider order, not arrival order.
// One report reads the same events for many months, so the result is kept for
// as long as the loaded list is.
const built = new WeakMap();
export function timelines(events) {
  const saved = built.get(events);
  if (saved?.size === events.length) return saved.result;
  const result = build(events);
  built.set(events, { size: events.length, result });
  return result;
}
// Spreading a long history into Math.min or Math.max overflows the stack.
export const earliest = (events) =>
  events.reduce((n, e) => Math.min(n, e.at), Infinity);
export const latest = (events) =>
  events.reduce((n, e) => Math.max(n, e.at), -Infinity);
function build(events) {
  const groups = new Map();
  for (const e of events) {
    const key = JSON.stringify([e.product, e.store, e.original_transaction]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.values()].map((rows) => {
    rows.sort((a, b) => a.at - b.at || (a.event < b.event ? -1 : 1));
    const starts = new Map();
    for (const e of rows)
      if (
        ["INITIAL_PURCHASE", "RENEWAL"].includes(e.type) &&
        e.period !== "TRIAL" &&
        !e.family &&
        e.cents > 0 &&
        e.purchased !== null &&
        e.expires > e.purchased
      ) {
        const [cycle, factor] = planLength(e.purchased, e.expires);
        starts.set(e.purchased, {
          start: e.purchased,
          end: e.expires,
          plan: e.plan,
          cycle,
          cents: e.cents,
          mrr: e.cents * factor,
        });
      }
    const paid = [...starts.values()].sort((a, b) => a.start - b.start);
    paid.forEach((p, i) => {
      if (paid[i + 1]) p.end = Math.min(p.end, paid[i + 1].start);
    });
    for (const e of rows) {
      // Stores keep access open while a failed renewal is retried.
      if (e.type === "BILLING_ISSUE" && e.grace) {
        const i = paid.findLastIndex((p) => p.start <= e.at),
          p = paid[i];
        if (p && e.grace > p.end)
          p.end = Math.min(e.grace, paid[i + 1]?.start ?? Infinity);
      }
      if (e.type === "SUBSCRIPTION_EXTENDED" && e.expires) {
        const p = paid.findLast((p) => p.start <= e.at);
        if (p && p === paid.at(-1)) p.end = Math.max(p.end, e.expires);
      }
      const refunded =
        e.type === "CANCELLATION" &&
        e.reason === "CUSTOMER_SUPPORT" &&
        !rows.some(
          (r) =>
            r.type === "REFUND_REVERSED" &&
            r.purchased === e.purchased &&
            r.at >= e.at,
        );
      if (refunded || e.type === "EXPIRATION") {
        const p = refunded
          ? paid.find((p) => p.start === e.purchased)
          : (paid.find((p) => p.start === e.purchased) ??
            paid.findLast(
              (p) =>
                p.start <= e.at && (e.expires === null || e.expires > p.start),
            ));
        // A late expiration for an earlier term must not end a newer one.
        if (p && e.at < p.end)
          p.end = Math.max(p.start, refunded ? e.at : (e.expires ?? e.at));
      }
    }
    const trial = rows.find(
      (e) => e.type === "INITIAL_PURCHASE" && e.period === "TRIAL" && !e.family,
    );
    return {
      product: rows[0].product,
      customer: rows.findLast((e) => e.customer)?.customer ?? null,
      country: rows.findLast((e) => e.country)?.country ?? null,
      // Without its first purchase a subscription began before coverage.
      observedStart: rows.some((e) => e.type === "INITIAL_PURCHASE"),
      trial: trial && {
        start: trial.purchased ?? trial.at,
        end: trial.expires,
      },
      paid,
      rows,
    };
  });
}
const paidAt = (t, at) => t.paid.find((p) => p.start <= at && p.end > at);
const mrrAt = (t, at) => paidAt(t, at)?.mrr ?? 0;
function tally(items) {
  const out = new Map();
  for (const [key, value = 1] of items)
    out.set(key, (out.get(key) || 0) + value);
  return [...out].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}
export function loadEvents(db, product = "") {
  return db
    .prepare("SELECT * FROM subscription_events WHERE (?='' OR product=?)")
    .all(product, product);
}

export const subscriptionMetrics = (events, month, now = Date.now()) =>
  subscriptionRange(events, monthStart(month), monthEnd(month), now);
export function subscriptionRange(events, start, close, now = Date.now()) {
  const at = Math.min(close - 1, now);
  if (!events.length || start > now) return null;
  const within = (t) => t >= start && t <= at;
  const subs = timelines(events);
  const coverage = earliest(events);
  if (coverage > at) return null;
  const covered = coverage <= start;
  const active = subs.filter((s) => paidAt(s, at));
  const opening = subs.filter((s) => paidAt(s, start));
  const lost = opening.filter((s) => !paidAt(s, at));
  const openingMRR = opening.reduce((n, s) => n + mrrAt(s, start), 0);
  const lostMRR = opening.reduce(
    (n, s) => n + Math.max(0, mrrAt(s, start) - mrrAt(s, at)),
    0,
  );
  const mrr = active.reduce((n, s) => n + mrrAt(s, at), 0);
  let upgrades = 0,
    downgrades = 0,
    reactivations = 0,
    renewals = 0;
  for (const s of subs)
    s.paid.forEach((p, i) => {
      const before = s.paid[i - 1];
      if (!before || !within(p.start)) return;
      if (p.start - before.end > day) reactivations++;
      else renewals++;
      if (p.plan !== before.plan) {
        if (p.mrr > before.mrr) upgrades++;
        else if (p.mrr < before.mrr) downgrades++;
      }
    });
  const count = (type, test = () => true) =>
    events.filter((e) => e.type === type && within(e.at) && test(e)).length;
  const support = (e) => e.reason === "CUSTOMER_SUPPORT";
  const started = subs.filter(
    (s) => s.observedStart && s.paid[0] && within(s.paid[0].start),
  );
  const trials = subs.filter((s) => s.trial && within(s.trial.start));
  const matured = trials.filter(
    (s) => s.trial.end !== null && s.trial.end <= now,
  );
  const converted = matured.filter((s) => s.paid.length);
  const identified = active.every((s) => s.customer);
  const paying = subs.flatMap((s) =>
    s.paid.filter((p) => within(p.start)).map((p) => [s.customer, p.cents]),
  );
  const payers = new Set(paying.map(([id]) => id));
  return {
    asOf: at,
    coverage,
    covered,
    active: active.length,
    customers: identified ? new Set(active.map((s) => s.customer)).size : null,
    activeTrials: subs.filter(
      (s) =>
        s.trial && s.trial.start <= at && s.trial.end > at && !paidAt(s, at),
    ).length,
    new: started.length,
    renewals,
    cancellations: count("CANCELLATION", (e) => !support(e)),
    expirations: count("EXPIRATION"),
    refunds: count("CANCELLATION", support),
    billingIssues: count("BILLING_ISSUE"),
    upgrades,
    downgrades,
    reactivations,
    trials: trials.length,
    trialConversion: ratio(converted.length, matured.length),
    maturedTrials: matured.length,
    mrr: Math.round(mrr),
    arr: Math.round(mrr * 12),
    openingActive: opening.length,
    lost: lost.length,
    churn: covered ? ratio(lost.length, opening.length) : null,
    retention:
      covered && opening.length ? 1 - lost.length / opening.length : null,
    revenueChurn: covered ? ratio(lostMRR, openingMRR) : null,
    revenuePerCustomer:
      payers.size && !payers.has(null)
        ? Math.round(paying.reduce((n, [, c]) => n + c, 0) / payers.size)
        : null,
    cycles: tally(active.map((s) => [paidAt(s, at).cycle])),
    plans: tally(active.map((s) => [paidAt(s, at).plan])).map(([plan, n]) => ({
      plan,
      active: n,
      mrr: Math.round(
        active.reduce(
          (sum, s) => sum + (paidAt(s, at).plan === plan ? mrrAt(s, at) : 0),
          0,
        ),
      ),
    })),
    entitlements: tally(
      active.flatMap((s) => {
        // Access can change later, so an earlier month shows what applied then.
        const then =
          s.rows.findLast((e) => e.entitlements && e.at <= at)?.entitlements ??
          null;
        if (then === null) return [["Not reported"]];
        const ids = JSON.parse(then);
        return ids.length ? ids.map((id) => [id]) : [["No entitlement"]];
      }),
    ),
    countries: tally(active.map((s) => [s.country ?? "Unknown"])),
    reasons: tally(
      events
        .filter((e) => e.type === "CANCELLATION" && within(e.at))
        .map((e) => [e.reason ?? "Not provided"]),
    ),
  };
}

function addMonths(at, months) {
  const d = new Date(at),
    date = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(date, last));
  return d.getTime();
}
// Each subscription is checked on its own anniversary. Subscriptions that have
// not reached it are left out of the rate instead of counting as lost.
export function cohorts(events, month, now = Date.now(), length = 6) {
  const subs = timelines(events).filter((s) => s.observedStart && s.paid[0]);
  const at = Math.min(monthEnd(month) - 1, now);
  return Array.from({ length }, (_, i) => shiftMonth(month, i + 1 - length))
    .map((cohort) => {
      const members = subs.filter(
        (s) =>
          s.paid[0].start >= monthStart(cohort) &&
          s.paid[0].start < monthEnd(cohort),
      );
      return {
        cohort,
        size: members.length,
        retained: Array.from({ length }, (_, k) => {
          let eligible = 0,
            kept = 0;
          for (const s of members) {
            const check = addMonths(s.paid[0].start, k);
            if (check > at) continue;
            eligible++;
            // Stores can renew shortly after the anniversary.
            if (s.paid.some((p) => p.start <= check + 3 * day && p.end > check))
              kept++;
          }
          return ratio(kept, eligible);
        }),
      };
    })
    .filter((c) => c.size);
}
