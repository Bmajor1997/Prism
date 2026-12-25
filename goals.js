import { randomUUID } from "node:crypto";
import { validDate } from "./domain.js";
import { measure, metrics, shared } from "./metrics.js";
import {
  bounded,
  monthEnd,
  monthStart,
  parseCents,
  ratio,
  required,
  shiftMonth,
  transaction,
} from "./money.js";
import { notify } from "./notifications.js";
import { nameOf } from "./view-kit.js";
const day = 86400000;
export const cadences = {
  once: "One target date",
  monthly: "Every month",
  quarterly: "Every quarter",
  annual: "Every year",
};
export const units = { usd: "US dollars", n: "Number", pct: "Percent" };
export const statuses = {
  achieved: "Achieved",
  on_track: "On track",
  behind: "Behind",
  missed: "Not reached",
  upcoming: "Not started",
  open: "Month in progress",
  unavailable: "Unavailable",
};
const length = { monthly: 1, quarterly: 3, annual: 12 };
const at = (date) => Date.parse(date + "T00:00:00Z");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const monthOf = (ms) => iso(ms).slice(0, 7);

// A limit or a rate can still change until its period ends, so it is judged
// only then. A total or a level is achieved the moment it is reached.
const judged = (goal) => !!(goal.lower || metrics[goal.metric]?.closes);

// The period that contains a moment. End is the first moment after it. Totals
// count whole months, so their last month is finished before they are judged.
export function periodAt(goal, now) {
  if (goal.cadence === "once")
    return {
      start: at(goal.starts),
      end: metrics[goal.metric]?.flow
        ? monthEnd(goal.ends.slice(0, 7))
        : at(goal.ends) + day,
    };
  const last = goal.ends ? at(goal.ends) : Infinity;
  const month = monthOf(Math.max(at(goal.starts), Math.min(now, last)));
  const size = length[goal.cadence];
  const first = shiftMonth(month, -((Number(month.slice(5)) - 1) % size));
  return {
    start: Math.max(monthStart(first), monthStart(goal.starts.slice(0, 7))),
    end: monthStart(shiftMonth(first, size)),
  };
}
const monthsIn = ({ start, end }, now = Infinity) => {
  const out = [];
  for (
    let m = monthOf(start);
    monthStart(m) < end && monthStart(m) <= now;
    m = shiftMonth(m, 1)
  )
    out.push(m);
  return out;
};
function actual(db, goal, period, moment) {
  // A level is read where the period ended, not where it stands today.
  const now = Math.min(moment, period.end);
  const none = { value: null, source: "Unavailable", asOf: null };
  if (goal.metric === "custom") {
    const row = db
      .prepare(
        "SELECT date,value FROM goal_checkins WHERE goal=? AND date>=? AND date<? ORDER BY date DESC LIMIT 1",
      )
      .get(goal.id, iso(period.start), iso(period.end));
    return row
      ? { value: row.value, source: "Your records", asOf: at(row.date) }
      : none;
  }
  const metric = metrics[goal.metric],
    product = goal.product ?? "";
  const months = monthsIn(period, now);
  if (!months.length) return none;
  if (metric.flow) {
    // A year-to-date metric is rebuilt from its months for any period.
    const id = metric.year ? "monthly_revenue" : goal.metric;
    const read = months.map((m) => measure(db, id, product, m, now));
    const known = read.filter((r) => r.value !== null);
    if (!known.length) return none;
    return {
      ...known.at(-1),
      value:
        known.reduce((n, r) => n + r.value, 0) -
        (id === "net_profit"
          ? read.reduce((n, r) => n + (r.value === null ? r.spent : 0), 0)
          : 0),
      missing: read.length - known.length,
    };
  }
  let month = months.at(-1),
    provisional = false;
  // A rate for an unfinished month is not comparable with a finished one.
  if (metric.closes && monthEnd(month) > now) {
    if (months.length > 1) month = months.at(-2);
    else provisional = true;
  }
  return { ...measure(db, goal.metric, product, month, now), provisional };
}
const before = (goal, period) => {
  const count = monthsIn(period).length;
  return {
    start: monthStart(shiftMonth(monthOf(period.start), -count)),
    end: monthStart(monthOf(period.start)),
  };
};
// Without a baseline of its own, each period starts from the month before it.
function baselineFor(db, goal, period, now) {
  const metric = metrics[goal.metric];
  if (goal.baseline !== null || !metric || metric.flow) return goal.baseline;
  const month = shiftMonth(monthOf(period.start), -1);
  return monthEnd(month) > now
    ? null
    : measure(db, goal.metric, goal.product ?? "", month, now).value;
}
export function evaluate(
  db,
  goal,
  now = Date.now(),
  period,
  { saved, previous = false } = {},
) {
  period ??= periodAt(goal, now);
  const metric = metrics[goal.metric];
  const flow = metric ? !!metric.flow : false,
    lower = !!goal.lower;
  const reading = actual(db, goal, period, now);
  const { value } = reading,
    target = saved?.target ?? goal.target,
    baseline = saved?.baseline ?? baselineFor(db, goal, period, now);
  const over = now >= period.end;
  const elapsed = Math.min(
    1,
    Math.max(0, (now - period.start) / (period.end - period.start)),
  );
  const daysLeft = Math.max(0, Math.ceil((period.end - now) / day));
  const out = {
    ...reading,
    baseline,
    period,
    daysLeft,
    elapsed,
    progress: null,
    remaining: null,
    pace: null,
    growth: null,
    subscribers: null,
    estimate: null,
    reason: null,
    previous:
      goal.metric === "custom" || !previous
        ? null
        : actual(db, goal, before(goal, period), now).value,
  };
  if (now < Math.max(period.start, at(goal.starts)))
    return { ...out, value: null, status: "upcoming" };
  if (value === null)
    return {
      ...out,
      status: "unavailable",
      reason:
        goal.metric === "custom"
          ? "Record a value for this period"
          : "No source data for this period",
    };
  const met = lower ? value <= target : value >= target;
  out.remaining = Math.max(0, lower ? value - target : target - value);
  const cap = flow && lower;
  // It began past the target, so distance from the baseline has no meaning.
  const fell =
    !met &&
    !flow &&
    baseline !== null &&
    (lower ? baseline <= target : baseline >= target);
  // A limit is used up. A level moves from its baseline to its target.
  if (cap) {
    out.progress = ratio(value, target);
    out.remaining = Math.max(0, target - value);
  } else if (met) out.progress = 1;
  else if (fell && lower) out.progress = target > 0 ? target / value : null;
  else if (flow || fell || (baseline === null && !lower))
    out.progress = target > 0 ? Math.max(0, value / target) : null;
  else if (baseline !== null && baseline !== target)
    out.progress = Math.max(0, (value - baseline) / (target - baseline));

  if (over) return { ...out, status: met ? "achieved" : "missed" };
  const monthsLeft = daysLeft / (365.25 / 12);
  if (!met && !cap) {
    out.pace = out.remaining / Math.max(monthsLeft, 1 / 30);
    if (
      !flow &&
      value > 0 &&
      target > 0 &&
      goal.unit !== "pct" &&
      monthsLeft >= 1
    )
      out.growth = (target / value) ** (1 / monthsLeft) - 1;
    if (goal.metric === "paying_subscribers")
      out.subscribers = Math.ceil(out.remaining);
    else if (["mrr", "arr"].includes(goal.metric)) {
      const paying = measure(
        db,
        "paying_subscribers",
        goal.product ?? "",
        monthOf(now),
        now,
      ).value;
      if (paying && value > 0)
        out.subscribers = Math.ceil(out.remaining / (value / paying));
    }
  }
  // Projections need enough observed time to mean anything.
  const passed = now - period.start;
  if (!met && !cap && passed >= 14 * day) {
    const from = flow ? 0 : baseline;
    const speed = from === null ? 0 : (value - from) / passed;
    const left = target - value;
    if (speed && left / speed > 0 && left / speed < 3650 * day)
      out.estimate = now + left / speed;
  }
  if (cap) {
    const projected = passed >= 14 * day ? value / elapsed : null;
    out.projected = projected;
    return {
      ...out,
      status: !met || projected > target ? "behind" : "on_track",
      reason: !met
        ? "Limit exceeded"
        : projected > target
          ? "The current pace would exceed the limit"
          : null,
    };
  }
  if (met && !judged(goal)) return { ...out, status: "achieved" };
  if (met)
    return {
      ...out,
      status: "on_track",
      reason: reading.provisional
        ? "Month in progress"
        : "Judged when the period ends",
    };
  if (reading.provisional)
    return {
      ...out,
      status: "open",
      reason: "Rates are compared when the month ends",
    };
  if (fell)
    return {
      ...out,
      status: "behind",
      reason: "It started past the target and has moved back",
    };
  if (!flow && baseline === null)
    return {
      ...out,
      status: "unavailable",
      reason: "Add a baseline to compare pace",
    };
  return {
    ...out,
    status: (out.progress ?? 0) + 1e-9 >= elapsed ? "on_track" : "behind",
  };
}

// ---- Owner changes
export function parseValue(unit, text) {
  if (unit === "usd") return parseCents(text, { negative: true });
  const n = Number(text);
  if (
    !required(String(text ?? ""), 30) ||
    !Number.isFinite(n) ||
    Math.abs(n) > 1e12
  )
    throw Error("Enter a number");
  return unit === "pct" ? n / 100 : n;
}
const optional = (unit, text) => (text ? parseValue(unit, text) : null);
const checkDates = (starts, ends, cadence) => {
  if (!validDate(starts) || starts < "2000-01-01")
    throw Error("Choose a start date after 1999");
  if (cadence === "once" && !ends) throw Error("Choose a target date");
  if (ends && (!validDate(ends) || ends <= starts))
    throw Error("The target date must be after the start date");
  if (ends && at(ends) - at(starts) > 3660 * day)
    throw Error("Choose a target date within ten years");
};
const find = (db, v) => {
  const goal = db.prepare("SELECT * FROM goals WHERE id=?").get(v.goal);
  if (!goal) throw Error("Choose a goal");
  return goal;
};
export function saveGoal(db, v, _context, now = Date.now()) {
  const metric = Object.hasOwn(metrics, v.metric) ? metrics[v.metric] : null;
  if (!metric && v.metric !== "custom") throw Error("Choose a measure");
  if (!Object.hasOwn(cadences, v.cadence)) throw Error("Choose how often");
  const unit = metric?.unit ?? v.unit;
  if (!Object.hasOwn(units, unit)) throw Error("Choose a unit");
  if (!metric && !required(v.name, 100)) throw Error("Name a custom goal");
  if (!bounded(v.name ?? "", 100)) throw Error("Use a shorter name");
  checkDates(v.starts, v.ends, v.cadence);
  const lower = metric ? !!metric.lower : v.lower === "yes";
  const target = parseValue(unit, v.target);
  if (metric?.flow && target <= 0) throw Error("Enter a target above zero");
  let baseline = optional(unit, v.baseline);
  // A level starts from where it stood in the last complete month. A repeating
  // goal finds that month for each period, and a later start waits for it.
  const last = shiftMonth(v.starts.slice(0, 7), -1);
  if (
    baseline === null &&
    metric &&
    !metric.flow &&
    v.cadence === "once" &&
    monthEnd(last) <= now
  )
    baseline = measure(db, v.metric, v.product || "", last, now).value;
  return transaction(db, () => {
    if (
      db.prepare("SELECT count(*) n FROM goals WHERE archived IS NULL").get()
        .n >= 50
    )
      throw Error("Archive a goal before adding another. The limit is 50");
    db.prepare(
      "INSERT INTO goals(id,product,name,metric,unit,lower,baseline,target,starts,ends,cadence,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      randomUUID(),
      v.product || null,
      v.name?.trim() || metric.name,
      v.metric,
      unit,
      Number(lower),
      baseline,
      target,
      v.starts,
      v.ends || null,
      v.cadence,
      now,
      now,
    );
    return {
      message:
        metric?.flow && v.ends && v.cadence === "once"
          ? "Goal saved. Totals count whole months, so it ends on " +
            iso(monthEnd(v.ends.slice(0, 7)) - day)
          : "Goal saved",
    };
  });
}
// Empty fields keep their saved value.
export function changeGoal(db, v, _context, now = Date.now()) {
  const goal = find(db, v);
  if (goal.archived) throw Error("Restore this goal first");
  const ends = v.ends || goal.ends;
  checkDates(goal.starts, ends, goal.cadence);
  if (!bounded(v.name ?? "", 100)) throw Error("Use a shorter name");
  const target = optional(goal.unit, v.target) ?? goal.target;
  if (metrics[goal.metric]?.flow && target <= 0)
    throw Error("Enter a target above zero");
  // Periods that already ended are recorded with the target they had.
  recordGoal(db, goal, now);
  transaction(db, () => {
    // One target date has one result. A new target opens it again.
    if (
      goal.cadence === "once" &&
      target !== goal.target &&
      now < periodAt(goal, now).end
    )
      db.prepare("DELETE FROM goal_results WHERE goal=? AND ends IN (?,?)").run(
        goal.id,
        iso(periodAt(goal, now).end - day),
        goal.ends,
      );
    db.prepare(
      "UPDATE goals SET name=?,target=?,baseline=?,ends=?,updated=?,checked=0 WHERE id=?",
    ).run(
      v.name?.trim() || goal.name,
      target,
      optional(goal.unit, v.baseline) ?? goal.baseline,
      ends,
      now,
      goal.id,
    );
  });
  return {
    message: "Goal updated. Earlier results keep their original target",
  };
}
export function archiveGoal(db, v, _context, now = Date.now()) {
  const goal = find(db, v);
  transaction(db, () => {
    db.prepare("UPDATE goals SET archived=?,checked=0 WHERE id=?").run(
      goal.archived ? null : now,
      goal.id,
    );
    db.prepare(
      "UPDATE notifications SET active=0 WHERE key GLOB 'goal:' || ? || ':*'",
    ).run(goal.id);
  });
  return {
    message: goal.archived
      ? "Goal restored"
      : "Goal archived. Its history is kept",
  };
}
export function checkIn(db, v, _context, now = Date.now()) {
  const goal = find(db, v);
  if (goal.metric !== "custom" || goal.archived)
    throw Error("Only an active custom goal takes recorded values");
  if (!validDate(v.date) || at(v.date) > now + day)
    throw Error("Choose a date that is not in the future");
  const value = parseValue(goal.unit, v.value);
  transaction(db, () => {
    db.prepare(
      "INSERT INTO goal_checkins VALUES(?,?,?) ON CONFLICT(goal,date) DO UPDATE SET value=excluded.value",
    ).run(goal.id, v.date, value);
    db.prepare("UPDATE goals SET checked=0 WHERE id=?").run(goal.id);
  });
  return { message: "Value recorded" };
}

// ---- History. Recent periods stay open for late records, then stay fixed.
const settle = 35 * day;
// The saved result of one period. Earlier versions saved the exact date.
export const resultFor = (db, goal, period) =>
  db
    .prepare(
      "SELECT * FROM goal_results WHERE goal=? AND ends IN (?,?) ORDER BY ends DESC LIMIT 1",
    )
    .get(
      goal.id,
      iso(period.end - day),
      goal.cadence === "once" ? goal.ends : null,
    );
function recordGoal(db, goal, now) {
  const current = periodAt(goal, now);
  const periods = [current];
  if (goal.cadence !== "once")
    for (let p = current; ;) {
      p = periodAt(goal, p.start - 1);
      if (p.start >= periods.at(-1).start || p.end <= now - settle) break;
      periods.push(p);
    }
  transaction(db, () => {
    for (const period of periods) {
      const saved = resultFor(db, goal, period);
      const closed = now >= period.end;
      if (saved && closed && period.end <= now - settle) continue;
      const e = evaluate(db, goal, now, period, { saved });
      if (!closed && e.status !== "achieved") continue;
      // Reaching a total or level is kept even if it moves afterwards.
      const reached =
        (judged(goal) ? null : saved?.reached) ??
        (e.status === "achieved" ? Math.min(now, period.end - 1) : null);
      const outcome = reached ? "achieved" : e.status;
      db.prepare(
        `INSERT INTO goal_results(goal,starts,ends,target,value,outcome,reached,updated,baseline) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(goal,starts,ends) DO UPDATE SET value=COALESCE(excluded.value,value),outcome=excluded.outcome,reached=excluded.reached,updated=excluded.updated,baseline=excluded.baseline`,
      ).run(
        goal.id,
        saved?.starts ?? iso(period.start),
        saved?.ends ?? iso(period.end - day),
        saved?.target ?? goal.target,
        e.value,
        outcome,
        reached,
        now,
        e.baseline,
      );
      if (
        saved?.outcome !== outcome &&
        ["achieved", "missed"].includes(outcome)
      )
        notify(
          db,
          `goal:${goal.id}:${iso(period.start)}`,
          goal.product,
          `Goal ${outcome === "achieved" ? "achieved" : "not reached"} · ${goal.name}`,
          "info",
        );
    }
    db.prepare("UPDATE goals SET checked=? WHERE id=?").run(now, goal.id);
  });
}
export function recordGoals(db, now = Date.now()) {
  const due = db
    .prepare(
      "SELECT * FROM goals WHERE archived IS NULL AND checked<? ORDER BY checked LIMIT 10",
    )
    .all(now - 3600000);
  let failed = 0;
  shared(() => {
    for (const goal of due)
      try {
        recordGoal(db, goal, now);
      } catch {
        // One damaged goal must not hold back the others behind it.
        failed++;
        db.prepare("UPDATE goals SET checked=? WHERE id=?").run(now, goal.id);
      }
  });
  if (failed) throw Error(failed + " goals could not be recorded");
  return due.length;
}
export const activeGoals = (db, product = "") =>
  db
    .prepare(
      "SELECT * FROM goals WHERE archived IS NULL AND (?='' OR product=?) ORDER BY product IS NOT NULL,ends IS NULL,ends,name",
    )
    .all(product, product);
export const scopeName = (db, id) => (id ? nameOf(db, id) : "Whole business");
