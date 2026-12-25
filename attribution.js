import { randomUUID } from "node:crypto";
import { digest } from "./security.js";
import { insertRecord } from "./records.js";
import { profitAndLoss } from "./profit.js";
import { report } from "./metrics.js";
import { loadEvents, timelines } from "./subscription-metrics.js";
import {
  bounded,
  csvDate,
  monthEnd,
  monthStart,
  parseCSV,
  parseCents,
  ratio,
  required,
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
const slug = (v) =>
  v
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
function owned(db, id) {
  const row = db.prepare("SELECT * FROM campaigns WHERE id=?").get(String(id));
  if (!row) throw Error("Campaign not found");
  return row;
}
function identifier(db, campaign) {
  const saved = db
    .prepare("SELECT utm FROM campaign_tracking WHERE campaign=?")
    .get(campaign.id)?.utm;
  if (saved) return saved;
  const base = slug(campaign.name) || "campaign";
  const taken = db.prepare(
    "SELECT 1 FROM campaign_tracking WHERE product=? AND utm=?",
  );
  let utm = base;
  for (let i = 2; taken.get(campaign.product, utm); i++) utm = base + "-" + i;
  db.prepare("INSERT INTO campaign_tracking VALUES (?,?,?)").run(
    campaign.id,
    campaign.product,
    utm,
  );
  return utm;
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
  const campaign = owned(db, v.campaign);
  let url;
  try {
    url = new URL(v.destination);
  } catch {
    throw Error("Enter a full https:// landing page address");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Enter a full https:// landing page address");
  const tags = {
    source: slug(v.source ?? ""),
    medium: slug(v.medium ?? ""),
    content: slug(v.content ?? ""),
  };
  if (!tags.source || !tags.medium) throw Error("Enter a source and medium");
  return transaction(db, () => {
    url.searchParams.set("utm_source", tags.source);
    url.searchParams.set("utm_medium", tags.medium);
    url.searchParams.set("utm_campaign", identifier(db, campaign));
    if (tags.content) url.searchParams.set("utm_content", tags.content);
    if (url.href.length > 2000) throw Error("The address is too long");
    const saved = db
      .prepare("INSERT OR IGNORE INTO campaign_links VALUES (?,?,?,?,?,?,?)")
      .run(
        digest(campaign.id + url.href),
        campaign.id,
        url.href,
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

// An advertising report row posts its cost to Finance once. The same campaign,
// channel and date can never be counted again by a second import.
export function importAds(db, v) {
  const rows = parseCSV(v.csv, ["date", "campaign", "spend"]);
  if (!required(v.channel, 60)) throw Error("Name the advertising channel");
  const channel = slug(v.channel);
  if (!channel) throw Error("Name the advertising channel");
  const campaigns = db
    .prepare(
      "SELECT c.id,c.name,t.utm FROM campaigns c LEFT JOIN campaign_tracking t ON t.campaign=c.id WHERE c.product=?",
    )
    .all(v.product);
  const whole = (value) => {
    if (value === undefined || value === "") return null;
    const n = Number(value.replaceAll(",", ""));
    if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid count");
    return n;
  };
  return transaction(db, () => {
    let added = 0;
    const totals = new Map();
    rows.forEach((r, i) => {
      try {
        const named = campaigns.filter(
          (c) => c.utm === r.campaign || c.name === r.campaign,
        );
        if (named.length !== 1)
          throw Error(
            named.length
              ? "Several campaigns share this name. Use the tracking identifier"
              : "No campaign has this name or identifier",
          );
        const date = csvDate(r.date);
        const key = JSON.stringify([named[0].id, date]);
        const row = totals.get(key) ?? {
          campaign: named[0].id,
          date,
          cents: 0,
          impressions: null,
          clicks: null,
          conversions: null,
        };
        row.cents += parseCents(r.spend);
        for (const k of ["impressions", "clicks", "conversions"]) {
          const n = whole(r[k]);
          if (n !== null) row[k] = (row[k] ?? 0) + n;
        }
        totals.set(key, row);
      } catch (e) {
        throw Error("Row " + (i + 2) + ": " + e.message, { cause: e });
      }
    });
    for (const r of totals.values()) {
      const saved = db
        .prepare("INSERT OR IGNORE INTO ad_reports VALUES (?,?,?,?,?,?,?)")
        .run(
          r.campaign,
          channel,
          r.date,
          r.cents,
          r.impressions,
          r.clicks,
          r.conversions,
        );
      if (!saved.changes) continue;
      added++;
      if (r.cents)
        insertRecord(db, {
          product: v.product,
          kind: "expense",
          category: "marketing",
          date: r.date,
          currency: "USD",
          original: r.cents,
          description: "Advertising · " + channel,
          reference: digest(
            JSON.stringify(["ads", r.campaign, channel, r.date]),
          ),
          campaign: r.campaign,
        });
    }
    return {
      message:
        added +
        " days imported · " +
        (totals.size - added) +
        " already saved. Costs were added to Finance",
    };
  });
}

// Outcomes per tracking identifier from the connected analytics source.
function observed(db, product, month) {
  const touch = report(db, product, "acquisition", month);
  const traffic = report(db, product, "campaigns", month);
  const out = new Map();
  const add = (rows, name, visits, goals) => {
    for (const r of rows) {
      const row = out.get(r[name]) ?? { people: 0, conversions: null };
      row.people += r[visits];
      if (r[goals] !== null)
        row.conversions = (row.conversions ?? 0) + r[goals];
      out.set(r[name], row);
    }
  };
  if (touch) add(touch.rows, 2, 4, 5);
  else if (traffic) add(traffic.rows, 2, 3, 5);
  return {
    source: touch
      ? "PostHog first touch"
      : traffic
        ? "Google Analytics sessions"
        : null,
    rows: out,
  };
}
export function campaignResults(db, product, month) {
  const campaigns = db
    .prepare(
      "SELECT c.*,t.utm FROM campaigns c LEFT JOIN campaign_tracking t ON t.campaign=c.id WHERE c.product=? ORDER BY c.name",
    )
    .all(product);
  const total = profitAndLoss(db, month, product);
  const seen = observed(db, product, month);
  // Average first payment this month values a conversion. It is an estimate.
  const first = timelines(loadEvents(db, product))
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
  const money = db.prepare(
    "SELECT sum(e.cents) n FROM entries e JOIN entry_details d ON d.entry=e.id WHERE d.campaign=? AND e.kind=? AND e.date LIKE ?",
  );
  const ads = db.prepare(
    "SELECT sum(impressions) impressions,sum(clicks) clicks,sum(conversions) conversions FROM ad_reports WHERE campaign=? AND date LIKE ?",
  );
  const rows = campaigns.map((c) => {
    const spend = money.get(c.id, "expense", month + "%").n ?? 0;
    // Only manual revenue names its campaign. Provider sales never do.
    const direct =
      total.basis === "manual"
        ? money.get(c.id, "revenue", month + "%").n
        : null;
    const visits = c.utm ? seen.rows.get(c.utm) : undefined;
    const ad = ads.get(c.id, month + "%");
    const conversions = visits?.conversions ?? ad.conversions;
    const estimated =
      direct === null && conversions !== null && each !== null
        ? Math.round(conversions * each)
        : null;
    const revenue = direct ?? estimated;
    return {
      ...c,
      spend,
      direct,
      estimated,
      revenue,
      basis:
        direct !== null
          ? "Direct"
          : estimated !== null
            ? "Estimated"
            : "Unavailable",
      people: visits?.people ?? null,
      conversions,
      conversionSource:
        visits?.conversions != null
          ? seen.source
          : ad.conversions !== null
            ? "Advertising report"
            : "Unavailable",
      impressions: ad.impressions,
      clicks: ad.clicks,
      cpa: spend && conversions ? Math.round(spend / conversions) : null,
      cpc: spend && ad.clicks ? Math.round(spend / ad.clicks) : null,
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
  // Estimates can exceed what was sold, so they are capped before subtraction.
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
        : Math.max(0, total.revenue - (direct ?? 0) - (estimated ?? 0)),
    newSubscriptions: first.length || null,
    source: seen.source,
    unknown: [...seen.rows].filter(
      ([name]) => !campaigns.some((c) => c.utm === name),
    ),
  };
}
export function channelResults(db, product, month) {
  const channels = new Map();
  const at = (name) => {
    if (!channels.has(name))
      channels.set(name, { spend: null, people: null, conversions: null });
    return channels.get(name);
  };
  for (const r of db
    .prepare(
      "SELECT a.channel,sum(a.cents) cents FROM ad_reports a JOIN campaigns c ON c.id=a.campaign WHERE c.product=? AND a.date LIKE ? GROUP BY a.channel",
    )
    .all(product, month + "%"))
    at(r.channel).spend = r.cents;
  const touch = report(db, product, "acquisition", month),
    traffic = report(db, product, "campaigns", month);
  const rows = touch
    ? touch.rows.map((r) => [r[0] === "Not provided" ? r[3] : r[0], r[4], r[5]])
    : (traffic?.rows.map((r) => [r[0], r[3], r[5]]) ?? []);
  for (const [name, people, conversions] of rows) {
    const c = at(
      name === "Not provided" || name === "$direct"
        ? "Direct or unknown"
        : name,
    );
    c.people = (c.people ?? 0) + people;
    if (conversions !== null)
      c.conversions = (c.conversions ?? 0) + conversions;
  }
  return [...channels]
    .map(([name, c]) => ({
      name,
      ...c,
      rate: ratio(c.conversions, c.people),
      cpa:
        c.spend && c.conversions ? Math.round(c.spend / c.conversions) : null,
    }))
    .sort((a, b) => (b.people ?? 0) - (a.people ?? 0));
}
export function saveNote(db, v) {
  owned(db, v.campaign);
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
