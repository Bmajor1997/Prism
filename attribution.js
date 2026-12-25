import { slug, trackedLink } from "./public/links.js";
import { randomUUID } from "node:crypto";
import { digest } from "./security.js";
import { adReference, convert, deleteEntry, insertRecord } from "./records.js";
import { profitAndLoss } from "./profit.js";
import { eventMap } from "./provider-details.js";
import { report } from "./metrics.js";
import { loadEvents, timelines } from "./subscription-metrics.js";
import {
  bounded,
  csvDate,
  importRows,
  monthEnd,
  monthStart,
  parseCSV,
  parseCents,
  ratio,
  reason,
  required,
  tallyRows,
  transaction,
} from "./money.js";

export const templates = {
  launch: [
    "Product launch",
    "Introduce the product to people who have not used it.",
  ],
  feature: [
    "Feature release",
    "Tell existing customers what changed and why it helps.",
  ],
  offer: [
    "Limited offer",
    "Present one offer with its exact terms and end date.",
  ],
  winback: [
    "Win back",
    "Invite people who left to return. Contact only people who consented.",
  ],
};
function owned(db, v) {
  const row = db
    .prepare("SELECT * FROM campaigns WHERE id=? AND product=?")
    .get(String(v.campaign), String(v.product));
  if (!row) throw Error("Campaign not found");
  return row;
}
function identifier(db, campaign) {
  const saved = db
    .prepare("SELECT utm FROM campaign_tracking WHERE campaign=?")
    .get(campaign.id)?.utm;
  if (saved) return saved;
  const base = slug(campaign.name) || "campaign";
  // Two products can share one analytics property, so no two campaigns may
  // share an identifier.
  const taken = db.prepare("SELECT 1 FROM campaign_tracking WHERE utm=?");
  let utm = base;
  for (let i = 2; taken.get(utm); i++) utm = base + "-" + i;
  db.prepare("INSERT INTO campaign_tracking VALUES (?,?,?)").run(
    campaign.id,
    campaign.product,
    utm,
  );
  return utm;
}
// Campaigns made before identifiers existed get theirs when Prism starts.
export function assignIdentifiers(db) {
  const missing = db
    .prepare(
      "SELECT * FROM campaigns WHERE id NOT IN (SELECT campaign FROM campaign_tracking)",
    )
    .all();
  if (missing.length)
    transaction(db, () => missing.forEach((c) => identifier(db, c)));
}
export function campaignFromTemplate(db, v) {
  if (!Object.hasOwn(templates, v.template) || !required(v.name, 200))
    throw Error("Choose a template and name");
  const [, objective] = templates[v.template];
  transaction(db, () => {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO campaigns(id,product,name,objective) VALUES (?,?,?,?)",
    ).run(id, v.product, v.name.trim(), objective);
    identifier(db, { id, product: v.product, name: v.name });
  });
  return { message: "Campaign created as a draft" };
}
export function addLink(db, v) {
  const campaign = owned(db, v);
  return transaction(db, () => {
    const { address, tags } = trackedLink(v, identifier(db, campaign));
    const saved = db
      .prepare("INSERT OR IGNORE INTO campaign_links VALUES (?,?,?,?,?,?,?)")
      .run(
        digest(campaign.id + address),
        campaign.id,
        address,
        tags.source,
        tags.medium,
        tags.content || null,
        new Date().toISOString(),
      );
    return {
      message: saved.changes ? "Tracked link saved" : "Link already saved",
    };
  });
}

// A campaign, channel and date hold one cost in Finance. Importing a later
// report for the same day replaces it, because platforms revise their figures.
export function importAds(db, v, { preview } = {}) {
  const rows = parseCSV(v.csv, ["date", "campaign", "spend"]);
  if (!required(v.channel, 60)) throw Error("Name the advertising channel");
  const channel = slug(v.channel);
  if (!channel) throw Error("Name the advertising channel");
  const campaigns = db
    .prepare(
      "SELECT c.id,c.name,t.utm FROM campaigns c LEFT JOIN campaign_tracking t ON t.campaign=c.id WHERE c.product=?",
    )
    .all(v.product);
  // Platforms credit parts of a conversion, and write -- for no value.
  const amount = (value, fraction) => {
    if (value === undefined || /^(--?|n\/a)?$/i.test(value)) return null;
    const text = value.replaceAll(",", "");
    if (!/^\d{1,12}(\.\d+)?$/.test(text) || (!fraction && text.includes(".")))
      throw Error("Invalid count");
    return Number(text);
  };
  const totals = new Map();
  const read = (r) => {
    // An identifier is unique. A name can equal another one's identifier.
    const tracked = campaigns.filter((c) => c.utm === r.campaign);
    const named = tracked.length
      ? tracked
      : campaigns.filter((c) => c.name === r.campaign);
    if (named.length !== 1)
      throw Error(
        named.length
          ? "Several campaigns share this name. Use the tracking identifier"
          : "No campaign has this name or identifier",
      );
    const date = csvDate(r.date);
    const currency = (r.currency || r["currency code"] || "USD")
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw Error("Invalid currency");
    const key = JSON.stringify([named[0].id, date]);
    const kept = totals.get(key) ?? {
      campaign: named[0].id,
      date,
      currency,
      cents: 0,
      impressions: null,
      clicks: null,
      conversions: null,
    };
    if (kept.currency !== currency)
      throw Error("Use one currency for each campaign and day");
    const cents = parseCents(r.spend, { currency });
    kept.cents += cents;
    for (const k of ["impressions", "clicks", "conversions"]) {
      const n = amount(r[k], k === "conversions");
      if (n !== null) kept[k] = (kept[k] ?? 0) + n;
    }
    totals.set(key, kept);
    return {
      status: "new",
      key,
      name: named[0].name,
      detail: date,
      total: "Advertising cost",
      amount: [currency, cents],
    };
  };
  const settle = (r) => {
    const usd = convert(db, r.cents, r.currency, r.date);
    const { cents } = usd;
    const reference = adReference(r.campaign, channel, r.date);
    const before = db
      .prepare(
        "SELECT * FROM ad_reports WHERE campaign=? AND channel=? AND date=?",
      )
      .get(r.campaign, channel, r.date);
    const entry = db
      .prepare("SELECT entry FROM entry_details WHERE reference=?")
      .get(reference)?.entry;
    // A shorter report must not erase counts from a longer one.
    const next = Object.fromEntries(
      ["impressions", "clicks", "conversions"].map((k) => [
        k,
        r[k] ?? before?.[k] ?? null,
      ]),
    );
    if (
      before &&
      before.cents === cents &&
      !!entry === cents > 0 &&
      Object.entries(next).every(([k, n]) => before[k] === n)
    )
      return "saved";
    db.prepare("INSERT OR REPLACE INTO ad_reports VALUES (?,?,?,?,?,?,?)").run(
      r.campaign,
      channel,
      r.date,
      cents,
      next.impressions,
      next.clicks,
      next.conversions,
    );
    if (entry && cents) {
      // The record keeps its place, so a matched bank line stays matched.
      db.prepare("UPDATE entries SET cents=? WHERE id=?").run(cents, entry);
      db.prepare(
        "UPDATE entry_details SET original_currency=?,original_cents=?,rate=?,rate_source=? WHERE entry=?",
      ).run(r.currency, r.cents, usd.rate, usd.source, entry);
    } else if (entry) deleteEntry(db, entry);
    else if (cents)
      insertRecord(db, {
        product: v.product,
        kind: "expense",
        category: "marketing",
        date: r.date,
        currency: r.currency,
        original: r.cents,
        description: "Advertising · " + channel,
        reference,
        campaign: r.campaign,
      });

    return before ? "changed" : "new";
  };
  const results = importRows(
    db,
    rows,
    {
      preview,
      finish: (list) => {
        for (const [key, r] of totals) {
          let result;
          try {
            result = { status: settle(r) };
          } catch (e) {
            if (!preview) throw e;
            result = { status: "error", detail: reason(e) };
          }
          r.status = result.status;
          for (const item of list)
            if (item.key === key) Object.assign(item, result);
        }
      },
    },
    read,
  );
  const days = [...totals.values()];
  const added = tallyRows(days, "new"),
    changed = tallyRows(days, "changed");
  return {
    results,
    message:
      added +
      " days imported · " +
      (changed ? changed + " corrected · " : "") +
      (days.length - added - changed) +
      " already saved. Costs in Finance match this report",
  };
}

// Outcomes per tracking identifier from the connected analytics source.
// One source answers for the whole month, so campaigns stay comparable.
function analytics(db, product, month) {
  const touch = report(db, product, "acquisition", month);
  const traffic = report(db, product, "campaigns", month);
  // Without a funnel PostHog knows visitors but not who converted.
  const goal = eventMap(db, product).funnel.at(-1);
  const current = touch && (touch.goal === undefined || touch.goal === goal);
  const known = current && touch.rows.some((r) => r[5] !== null);
  if (touch && (known || !traffic))
    return {
      source: "PostHog first touch",
      converts: known,
      people: true,
      rows: touch.rows.map(([source, medium, campaign, referrer, n, c]) => [
        source === "Not provided" ? referrer : source,
        medium,
        campaign,
        n,
        current ? c : null,
      ]),
    };
  return traffic
    ? {
        source: "Google Analytics sessions",
        converts: true,
        people: false,
        rows: traffic.rows.map((r) => [r[0], r[1], r[2], r[3], r[5]]),
      }
    : { source: null, converts: false, people: false, rows: [] };
}
function observed(db, product, month) {
  const { rows, ...found } = analytics(db, product, month);
  const out = new Map();
  for (const [, , campaign, people, conversions] of rows) {
    const row = out.get(campaign) ?? { people: 0, conversions: null };
    row.people += people;
    if (conversions !== null)
      row.conversions = (row.conversions ?? 0) + conversions;
    out.set(campaign, row);
  }
  return { ...found, rows: out };
}
// The same results for each month of a profit history. What every month needs
// is read once.
export function campaignHistory(db, product, history) {
  const people = timelines(loadEvents(db, product));
  return history.map((total) => ({
    month: total.month,
    ...campaignResults(db, product, total.month, { total, people }),
  }));
}
export function campaignResults(db, product, month, known = {}) {
  const campaigns = db
    .prepare(
      "SELECT c.*,t.utm FROM campaigns c LEFT JOIN campaign_tracking t ON t.campaign=c.id WHERE c.product=? ORDER BY c.name",
    )
    .all(product);
  const total = known.total ?? profitAndLoss(db, month, product);
  const people = known.people ?? timelines(loadEvents(db, product));
  const seen = observed(db, product, month);
  // First payments this month value a conversion. It is an estimate.
  const first = people
    .filter(
      (s) =>
        s.observedStart &&
        s.paid[0]?.start >= monthStart(month) &&
        s.paid[0].start < monthEnd(month),
    )
    .map((s) => s.paid[0].cents);
  const each = first.length
    ? first.reduce((a, b) => a + b, 0) / first.length
    : null;
  const converted = [...seen.rows.values()].reduce(
    (n, r) => n + (r.conversions ?? 0),
    0,
  );
  // People convert without paying, or paid long ago. Campaigns share the first
  // payments that happened and can never claim more than those.
  const value = (n) =>
    Math.round(n * each * Math.min(1, first.length / converted));
  // One query for all campaigns, because a business can have hundreds.
  const money = new Map(
    db
      .prepare(
        "SELECT d.campaign,CASE e.kind WHEN 'revenue' THEN 'revenue' ELSE d.category END part,sum(e.cents) n FROM entries e JOIN entry_details d ON d.entry=e.id JOIN campaigns c ON c.id=d.campaign WHERE c.product=? AND e.date LIKE ? GROUP BY 1,2",
      )
      .all(product, month + "%")
      .map((r) => [r.campaign + " " + r.part, r.n]),
  );
  const ads = new Map(
    db
      .prepare(
        "SELECT a.campaign,sum(a.impressions) impressions,sum(a.clicks) clicks,sum(a.conversions) conversions,sum(CASE WHEN a.clicks IS NOT NULL THEN a.cents END) cents FROM ad_reports a JOIN campaigns c ON c.id=a.campaign WHERE c.product=? AND a.date LIKE ? GROUP BY 1",
      )
      .all(product, month + "%")
      .map((r) => [r.campaign, r]),
  );
  const none = {
    impressions: null,
    clicks: null,
    conversions: null,
    cents: null,
  };
  const rows = campaigns.map((c) => {
    const costs = (category) => money.get(c.id + " " + category) ?? 0;
    const spend = costs("marketing");
    // Only manual revenue names its campaign. Provider sales never do.
    const manual = total.basis === "manual";
    const gross = manual ? (money.get(c.id + " revenue") ?? null) : null;
    const direct = gross === null ? null : gross - costs("refunds");
    const visits = c.utm ? seen.rows.get(c.utm) : undefined;
    const ad = ads.get(c.id) ?? none;
    const conversions = seen.converts
      ? (visits?.conversions ?? null)
      : ad.conversions;
    const estimated =
      // Key events and platform reports count actions, not paying people.
      direct === null &&
      seen.converts &&
      seen.people &&
      conversions !== null &&
      each !== null
        ? conversions && value(conversions)
        : null;
    const revenue = direct ?? estimated;
    return {
      ...c,
      spend,
      gross,
      direct,
      // Over time a refund also counts in a month without a sale. It is no
      // reason to drop this month's estimate.
      confirmed:
        direct ??
        (manual && money.has(c.id + " refunds") ? -costs("refunds") : null),
      estimated,
      revenue,
      basis:
        direct !== null
          ? "Direct"
          : estimated !== null
            ? "Estimated"
            : "Unavailable",
      people: visits?.people ?? null,
      peopleSource: visits ? seen.source : null,
      conversions,
      conversionSource:
        conversions === null
          ? "Unavailable"
          : seen.converts
            ? seen.source
            : "Advertising report",
      reported: ad.conversions,
      impressions: ad.impressions,
      clicks: ad.clicks,
      cpa: spend && conversions ? Math.round(spend / conversions) : null,
      cpc: ad.cents && ad.clicks ? Math.round(ad.cents / ad.clicks) : null,
      roas: ratio(revenue, spend),
      roi: revenue === null ? null : ratio(revenue - spend, spend),
      profit: revenue === null ? null : revenue - spend,
    };
  });
  const sum = (key) =>
    rows.some((r) => r[key] !== null)
      ? rows.reduce((n, r) => n + (r[key] ?? 0), 0)
      : null;
  const direct = sum("direct"),
    estimated = sum("estimated");
  return {
    rows,
    revenue: total.revenue,
    marketing: total.marketing,
    spend: sum("spend") ?? 0,
    direct,
    estimated,
    unattributed:
      total.revenue === null
        ? null
        : Math.max(0, total.revenue - (sum("gross") ?? 0) - (estimated ?? 0)),
    newSubscriptions: first.length || null,
    source: seen.source,
    unknown: [...seen.rows].filter(
      ([name]) => !campaigns.some((c) => c.utm === name),
    ),
  };
}
const paidMedium =
  /^(cpc|ppc|cpm|cpv|cpa|display|banner|affiliate|retargeting|paid.*|.*paid|ads?)$/i;
// Paid and unpaid visits from one source stay apart, or free traffic would
// make an advertisement look cheaper than it is.
export function channelResults(db, product, month) {
  const channels = new Map();
  const at = (name) => {
    if (!channels.has(name))
      channels.set(name, { spend: null, people: null, conversions: null });
    return channels.get(name);
  };
  for (const r of db
    .prepare(
      "SELECT a.channel,sum(a.cents) cents,sum(a.conversions) conversions FROM ad_reports a JOIN campaigns c ON c.id=a.campaign WHERE c.product=? AND a.date LIKE ? GROUP BY a.channel",
    )
    .all(product, month + "%"))
    Object.assign(at(r.channel + " · paid"), {
      spend: r.cents,
      ads: r.conversions,
    });
  const seen = analytics(db, product, month);
  for (const [name, medium, , people, conversions] of seen.rows) {
    const c = at(
      ["Not provided", "$direct", "(direct)"].includes(name)
        ? "Direct or unknown"
        : name + (paidMedium.test(medium) ? " · paid" : ""),
    );
    c.people = (c.people ?? 0) + people;
    if (conversions !== null)
      c.conversions = (c.conversions ?? 0) + conversions;
  }
  return [...channels]
    .map(([name, { ads = null, ...c }]) => {
      const conversions = seen.converts ? c.conversions : ads;
      return {
        name,
        ...c,
        conversions,
        source:
          conversions === null
            ? "Unavailable"
            : seen.converts
              ? seen.source
              : "Advertising report",
        // Key events can happen several times for one person.
        rate:
          seen.converts && seen.people ? ratio(conversions, c.people) : null,
        cpa: c.spend && conversions ? Math.round(c.spend / conversions) : null,
      };
    })
    .sort((a, b) => (b.people ?? 0) - (a.people ?? 0));
}
export function saveNote(db, v) {
  owned(db, v);
  if (!required(v.result, 1000) || !bounded(v.next ?? "", 1000))
    throw Error("Describe the result");
  db.prepare("INSERT INTO campaign_reviews VALUES (?,?,?,?,?)").run(
    randomUUID(),
    v.campaign,
    v.result.trim(),
    (v.next ?? "").trim(),
    new Date().toISOString(),
  );
  return { message: "Campaign review saved" };
}
