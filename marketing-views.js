import {
  addLink,
  campaignFromTemplate,
  campaignHistory,
  campaignResults,
  channelResults,
  saveNote,
  templates,
} from "./attribution.js";
import { ratio } from "./money.js";
import { profitHistory } from "./profit.js";
import { sourceBlock, sourceForms, sourceStatus } from "./report-status.js";
import { field, file, nameOf, products, title, usdText } from "./view-kit.js";

// Three kinds of evidence that must never read as one.
const evidence = (r) => {
  const parts = [
    ["Confirmed by records", r.direct, "Entries that name a campaign", "done"],
    ["Estimated", r.estimated, "A share of first payments, not proof", "s1"],
    ["No campaign evidence", r.unattributed, "", "rest"],
  ];
  const known = parts.filter((p) => p[1] !== null);
  const base = {
    half: true,
    title: "What is known about revenue",
    unit: "usd",
    empty: "No revenue is recorded for this month.",
  };
  // Refunds can take a campaign below zero, and a share of a whole cannot be.
  return known.some((p) => p[1] < 0) ||
    (known.some((p) => p[0] === "Confirmed by records") &&
      known.every((p) => !p[1]))
    ? {
        ...base,
        type: "bars",
        note: "Refunds that name a campaign are subtracted.",
        rows: parts.map(([name, n, note]) => [name, n, note]),
      }
    : { ...base, type: "split", parts };
};
const providers = ["posthog", "posthogEU", "googleAnalytics"];
// Each source counts something else, so each is a line of its own.
function conversionTrend(months) {
  const sources = [
    ...new Set(
      months.flatMap((m) =>
        m.rows
          .filter((c) => c.conversions !== null)
          .map((c) => c.conversionSource),
      ),
    ),
  ];
  return {
    type: "trend",
    half: true,
    title: "Conversions over time",
    note:
      "All campaigns, from saved reports. A month without a report is left empty." +
      (sources.length > 1
        ? " The source changed, so the lines cannot be compared with each other."
        : ""),
    labels: months.map((m) => m.month),
    series: sources.map((source) => ({
      name: source,
      values: months.map((m) =>
        m.rows.some((c) => c.conversionSource === source)
          ? m.rows.reduce(
              (n, c) =>
                n + (c.conversionSource === source ? (c.conversions ?? 0) : 0),
              0,
            )
          : null,
      ),
    })),
    unit: "n",
    empty:
      "No campaign has reported conversions in the last twelve months. Connect an analytics source or import an advertising report.",
  };
}
// Measures that must not share a line: records and estimates, and people
// or conversions that different sources counted.
const measures = {
  cost: [
    "Cost",
    "usd",
    (c) => c.spend || null,
    "Marketing expenses that name the campaign.",
  ],
  direct: [
    "Revenue confirmed by records",
    "usd",
    (c) => c.confirmed,
    "Only entries that name the campaign, less refunds.",
  ],
  estimated: [
    "Estimated revenue",
    "usd",
    (c) => c.estimated,
    "A share of first payments. It does not prove that a campaign caused a sale.",
  ],
  ...Object.fromEntries(
    [
      ["posthog", "PostHog first touch"],
      ["google", "Google Analytics sessions"],
    ].map(([key, source]) => [
      "people_" + key,
      [
        "People · " + source,
        "n",
        (c) => (c.peopleSource === source ? c.people : null),
        "Only months in which this source reported.",
      ],
    ]),
  ),
  ...Object.fromEntries(
    [
      ["posthog", "PostHog first touch"],
      ["google", "Google Analytics sessions"],
      ["ads", "Advertising report"],
    ].map(([key, source]) => [
      "conversions_" + key,
      [
        "Conversions · " + source,
        "n",
        (c) => (c.conversionSource === source ? c.conversions : null),
        "Only months in which this source reported.",
      ],
    ]),
  ),
};
function campaignTrend(months, query) {
  const known = Object.keys(measures).filter((k) =>
    months.some((m) => m.rows.some((c) => measures[k][2](c) !== null)),
  );
  const chosen = known.includes(query.get("measure"))
    ? query.get("measure")
    : (known[0] ?? "cost");
  const [name, unit, read, note] = measures[chosen];
  const campaigns = months.at(-1).rows;
  const only = campaigns.find((c) => c.id === query.get("campaign"))?.id ?? "";
  const lines = campaigns
    .map((c) => ({
      id: c.id,
      name: c.name,
      values: months.map((m) => read(m.rows.find((r) => r.id === c.id))),
    }))
    .filter((l) => l.values.some((v) => v !== null))
    .map((l) => ({ ...l, sum: l.values.reduce((n, v) => n + (v ?? 0), 0) }))
    .sort((a, b) => b.sum - a.sum);
  const shown = only ? lines.filter((l) => l.id === only) : lines.slice(0, 3);
  return {
    filters: known.length && {
      group: groups[1],
      fields: [
        field("measure", "Measure over time", "select", {
          options: known.map((k) => [k, measures[k][0]]),
          value: chosen,
        }),
        field("campaign", "Campaign", "select", {
          required: false,
          options: [
            ["", lines.length > 3 ? "Three largest" : "All campaigns"],
            ...campaigns.map((c) => [c.id, c.name]),
          ],
          value: only,
        }),
      ],
    },
    chart: {
      type: "trend",
      group: groups[1],
      title: name + " by campaign",
      note:
        note +
        " Empty months have no record." +
        (!only && lines.length > 3
          ? ` The three largest of ${lines.length} are drawn, and the table lists all.`
          : ""),
      labels: months.map((m) => m.month),
      series: shown.map((l) => ({ name: l.name, values: l.values })),
      unit,
      empty: only
        ? "This campaign has no record of this measure in the last twelve months."
        : "No campaign has a cost, visitors or conversions in the last twelve months.",
    },
    table: lines.length && {
      group: groups[1],
      title: name + " by campaign and month",
      columns: [["Campaign"], ...months.map((m) => [m.month, unit])],
      rows: lines.map((l) => [l.name, ...l.values]),
    },
  };
}
const groups = ["Overview", "Campaigns", "Channels", "Tracked links"];
export function marketingView(db, { month, product, now, query }) {
  if (!product) {
    const rows = products(db).map((p) => [p, campaignResults(db, p.id, month)]);
    const total = (key) =>
      rows.some(([, r]) => r[key] !== null)
        ? rows.reduce((n, [, r]) => n + (r[key] ?? 0), 0)
        : null;
    return {
      cards: [
        ["Marketing cost", total("marketing"), "usd", "All products"],
        [
          "Confirmed by records",
          total("direct"),
          "usd",
          "Directly attributed revenue",
        ],
        [
          "Estimated campaign revenue",
          total("estimated"),
          "usd",
          "An estimate, not a record",
        ],
        [
          "New subscriptions",
          total("newSubscriptions"),
          "n",
          "First payments this month",
        ],
      ],
      visuals: [
        {
          type: "bars",
          half: true,
          title: "Marketing cost by product",
          rows: rows.map(([p, r]) => [
            p.name,
            r.marketing || null,
            r.marketing ? "" : "No marketing expense recorded",
          ]),
          unit: "usd",
          empty: "No marketing expenses are recorded this month.",
        },
        evidence({
          revenue: total("revenue"),
          direct: total("direct"),
          estimated: total("estimated"),
          unattributed: total("unattributed"),
        }),
        {
          type: "bars",
          half: true,
          title: "Cost per new subscription",
          note: "All marketing cost divided by first payments.",
          rows: rows.map(([p, r]) => [
            p.name,
            r.marketing && r.newSubscriptions
              ? Math.round(r.marketing / r.newSubscriptions)
              : null,
          ]),
          unit: "usd",
          empty: "This needs marketing cost and observed first payments.",
        },
      ],
      tables: [
        {
          title: "Marketing by product",
          columns: [
            ["Product"],
            ["Marketing cost", "usd"],
            ["Campaign cost", "usd"],
            ["Direct revenue", "usd"],
            ["Estimated revenue", "usd"],
            ["Unattributed revenue", "usd"],
            ["New subscriptions", "n"],
            ["Cost per new subscription", "usd"],
          ],
          rows: rows.map(([p, r]) => [
            p.name,
            r.marketing,
            r.spend,
            r.direct,
            r.estimated,
            r.unattributed,
            r.newSubscriptions,
            r.marketing && r.newSubscriptions
              ? Math.round(r.marketing / r.newSubscriptions)
              : null,
          ]),
        },
      ],
      forms: [],
      notes: [
        "Choose a product to see campaigns, channels and tracked links.",
        ...definitions,
      ],
    };
  }
  const history = profitHistory(db, month, product),
    months = campaignHistory(db, product, history),
    r = months.at(-1);
  const over = campaignTrend(months, query);
  const channels = channelResults(db, product, month);
  const links = db
    .prepare(
      "SELECT l.*,c.name FROM campaign_links l JOIN campaigns c ON c.id=l.campaign WHERE c.product=? ORDER BY l.created DESC LIMIT 200",
    )
    .all(product);
  const reviews = db
    .prepare(
      "SELECT r.*,c.name FROM campaign_reviews r JOIN campaigns c ON c.id=r.campaign WHERE c.product=? ORDER BY r.created DESC LIMIT 50",
    )
    .all(product);
  const options = r.rows.map((c) => [c.id, c.name]);
  const hidden = { name: "product", type: "hidden", value: product };
  const attributed =
    r.direct === null && r.estimated === null
      ? null
      : (r.direct ?? 0) + (r.estimated ?? 0);
  const conversions = r.rows.some((c) => c.conversions !== null)
    ? r.rows.reduce((n, c) => n + (c.conversions ?? 0), 0)
    : null;
  const status = sourceStatus(db, product, month, providers, now);
  const basis = {
    Direct: ["Confirmed by records", "good"],
    Estimated: ["Estimated", "warn"],
    Unavailable: ["No evidence yet", "neutral"],
  };
  // A budget covers the whole campaign, so its cost must as well.
  const lifetime = new Map(
    db
      .prepare(
        "SELECT d.campaign,sum(e.cents) cents FROM entries e JOIN entry_details d ON d.entry=e.id WHERE e.product=? AND e.kind='expense' AND d.category='marketing' AND d.campaign IS NOT NULL GROUP BY 1",
      )
      .all(product)
      .map((x) => [x.campaign, x.cents]),
  );
  const measured = channels.filter((c) => c.people !== null);
  return {
    groups,
    ...(over.filters && { filters: over.filters }),
    visuals: [
      {
        type: "trend",
        half: true,
        title: "Marketing cost",
        note: "All marketing expenses in the last twelve months.",
        labels: history.map((h) => h.month),
        series: [
          {
            name: "Marketing cost",
            kind: "bar",
            values: history.map((h) => h.marketing || null),
          },
        ],
        unit: "usd",
        empty: "No marketing expenses are recorded.",
      },
      conversionTrend(months),
      evidence(r),
      status.length &&
        sourceBlock(status, groups[0], "Where campaign visits come from"),
      // First in its part, so the choices above it stay beside it.
      r.rows.length && over.chart,
      {
        type: "campaigns",
        group: groups[1],
        title: "Campaigns",
        note: "This month. Estimated revenue is a share of first payments and does not prove a campaign caused a sale.",
        items: r.rows
          .toSorted((a, b) => b.spend - a.spend)
          .map((c) => ({
            name: c.name,
            detail: c.utm ?? "No identifier yet",
            status: [
              title(c.status),
              c.status === "active" ? "good" : "neutral",
            ],
            basis: basis[c.basis],
            cost: c.spend || null,
            revenue: c.revenue,
            spent: lifetime.get(c.id) ?? 0,
            budget: c.budget,
            budgetText:
              c.budget &&
              `${usdText(lifetime.get(c.id) ?? 0)} spent in total of a ${usdText(c.budget)} budget`,
            facts: [
              ["People", c.people, "n"],
              [
                "Conversions" +
                  (c.conversions === null ? "" : " · " + c.conversionSource),
                c.conversions,
                "n",
              ],
              ["Cost per conversion", c.cpa, "usd"],
              ["Return on ad spend", c.roas, "x"],
              ["Return on investment", c.roi, "pct"],
            ],
            actions: [
              [
                "link",
                {
                  campaign: c.id,
                  lock: ["campaign"],
                  title: "Tracked link for " + c.name,
                },
                "Create link",
              ],
              [
                "review",
                {
                  campaign: c.id,
                  lock: ["campaign"],
                  title: "Review " + c.name,
                },
                "Record review",
              ],
            ],
          })),
        empty: "No campaigns yet. Start one from a template.",
      },
      {
        type: "bars",
        half: true,
        group: groups[2],
        title: "People by channel",
        rows: measured
          .slice(0, 8)
          .map((c) => [
            c.name,
            c.people,
            c.rate === null ? "" : (c.rate * 100).toFixed(1) + "% converted",
          ]),
        unit: "n",
        empty: "No analytics report is saved for this month.",
      },
      {
        type: "bars",
        half: true,
        group: groups[2],
        title: "Conversions by channel",
        rows: channels
          .filter((c) => c.conversions !== null)
          .toSorted((a, b) => b.conversions - a.conversions)
          .slice(0, 8)
          .map((c) => [
            c.name,
            c.conversions,
            c.cpa ? usdText(c.cpa) + " each" : "",
          ]),
        unit: "n",
        empty: "No channel has reported conversions this month.",
      },
      {
        type: "list",
        group: groups[3],
        title: "Tracked links",
        note: "Prism does not count clicks on these. Your analytics source reports the visits.",
        items: links.slice(0, 50).map((l) => ({
          name: l.name + " · " + l.source,
          detail: l.url,
          actions: [["copy", l.url, "Copy link"]],
        })),
        empty: options.length
          ? "No tracked links yet."
          : "Create a campaign first. Its links then carry the campaign name.",
      },
    ].filter(Boolean),
    cards: [
      ["Marketing cost", r.marketing, "usd", "All marketing expenses"],
      [
        "Directly attributed revenue",
        r.direct,
        "usd",
        "Records that name a campaign",
      ],
      [
        "Estimated campaign revenue",
        r.estimated,
        "usd",
        "Share of this month's first payments",
      ],
      ["Unattributed revenue", r.unattributed, "usd", "No campaign evidence"],
      [
        "Cost per new subscription",
        r.marketing && r.newSubscriptions
          ? Math.round(r.marketing / r.newSubscriptions)
          : null,
        "usd",
        "All marketing cost, paid and unpaid sources",
      ],
      ["Conversions", conversions, "n", "Across campaigns with a source"],
      [
        "Return on ad spend",
        ratio(attributed, r.spend),
        "x",
        r.direct !== null && r.estimated !== null
          ? "Confirmed and estimated revenue"
          : r.direct !== null
            ? "Confirmed revenue only"
            : "Estimated revenue",
      ],
    ],
    tables: [
      {
        group: groups[1],
        title: "Campaign performance",
        columns: [
          ["Campaign"],
          ["Identifier"],
          ["Status"],
          ["Cost", "usd"],
          ["Budget", "usd"],
          ["People", "n"],
          ["Conversions", "n"],
          ["Conversion source"],
          ["Revenue", "usd"],
          ["Revenue basis"],
          ["Cost per conversion", "usd"],
          ["Return on spend", "n"],
          ["Return on investment", "pct"],
          ["Campaign profit", "usd"],
        ],
        rows: r.rows.map((c) => [
          c.name,
          c.utm ?? "",
          title(c.status),
          c.spend,
          c.budget,
          c.people,
          c.conversions,
          c.conversionSource,
          c.revenue,
          c.basis,
          c.cpa,
          c.roas,
          c.roi,
          c.profit,
        ]),
      },
      over.table,
      {
        group: groups[2],
        title: "Channel comparison",
        columns: [
          ["Channel"],
          ["People", "n"],
          ["Conversions", "n"],
          ["Conversion source"],
          ["Conversion rate", "pct"],
          ["Advertising cost", "usd"],
          ["Cost per conversion", "usd"],
        ],
        rows: channels.map((c) => [
          c.name,
          c.people,
          c.conversions,
          c.source,
          c.rate,
          c.spend,
          c.cpa,
        ]),
      },
      {
        group: groups[2],
        title: "Advertising delivery",
        columns: [
          ["Campaign"],
          ["Impressions", "n"],
          ["Clicks", "n"],
          ["Click rate", "pct"],
          ["Cost per click", "usd"],
          ["Conversions reported", "n"],
        ],
        rows: r.rows
          .filter((c) => c.impressions !== null || c.clicks !== null)
          .map((c) => [
            c.name,
            c.impressions,
            c.clicks,
            ratio(c.clicks, c.impressions),
            c.cpc,
            c.reported,
          ]),
      },
      {
        group: groups[3],
        title: "Tracked links",
        columns: [
          ["Campaign"],
          ["Source"],
          ["Medium"],
          ["Variant"],
          ["Address"],
          ["Open", "link"],
        ],
        rows: links.map((l) => [
          l.name,
          l.source,
          l.medium,
          l.content ?? "",
          l.url,
          l.url,
        ]),
      },
      r.unknown.length && {
        group: groups[2],
        title: "Traffic with unrecognized identifiers",
        columns: [["Identifier"], ["People", "n"], ["Conversions", "n"]],
        rows: r.unknown.map(([name, c]) => [name, c.people, c.conversions]),
      },
      {
        group: groups[1],
        title: "Campaign reviews",
        columns: [["Date"], ["Campaign"], ["Result"], ["Next step"]],
        rows: reviews.map((v) => [
          v.created.slice(0, 10),
          v.name,
          v.result,
          v.next,
        ]),
      },
    ],
    forms: [
      {
        group: groups[1],
        primary: true,
        action: "campaign-template",
        title: "Start a campaign from a template",
        submit: "Create draft campaign",
        fields: [
          hidden,
          field("template", "Template", "select", {
            options: Object.entries(templates).map(([k, [name]]) => [k, name]),
          }),
          field("name", "Campaign name", "text", { maxlength: 200 }),
        ],
      },
      options.length && {
        key: "link",
        group: groups[3],
        primary: true,
        identifiers: Object.fromEntries(
          r.rows.map((c) => [c.id, c.utm ?? "campaign"]),
        ),
        action: "campaign-link",
        title: "Create a tracked link",
        submit: "Save tracked link",
        fields: [
          hidden,
          field("campaign", "Campaign", "select", { options }),
          field("destination", "Landing page", "url", {
            hint: "Full https:// address",
          }),
          field("source", "Source", "text", {
            hint: "Where the link appears, such as newsletter or tiktok",
          }),
          field("medium", "Medium", "text", {
            hint: "Such as email or social. Use cpc for paid advertisements",
          }),
          field("content", "Variant", "text", { required: false }),
        ],
      },
      options.length && {
        group: groups[2],
        primary: true,
        action: "ads-import",
        import: "ads-import",
        columns: ["date", "campaign", "spend"],
        optional: ["currency", "impressions", "clicks", "conversions"],
        title: "Import advertising report",
        submit: "Import advertising costs",
        fields: [
          hidden,
          field("channel", "Channel", "text", {
            hint: "Use the same name as the link source",
          }),
          file("Report CSV"),
        ],
        note: "Prism is not connected to any advertising account, so costs come from reports you export. The campaign is its name or identifier. Other currencies need a saved exchange rate. Each day's cost is kept once in Finance, and a later report for the same day corrects it.",
      },
      options.length && {
        key: "review",
        row: true,
        action: "campaign-review",
        title: "Record campaign review",
        submit: "Save campaign review",
        fields: [
          hidden,
          field("campaign", "Campaign", "select", { options }),
          field("result", "What happened", "textarea", { maxlength: 1000 }),
          field("next", "Next step", "textarea", {
            required: false,
            maxlength: 1000,
          }),
        ],
      },
      ...sourceForms(month),
    ].filter(Boolean),
    notes: [
      r.source
        ? "People and conversions for " +
          nameOf(db, product) +
          " come from " +
          r.source +
          "."
        : "No analytics report is saved for this month. Refresh detailed reports under Products → Analytics.",
      ...definitions,
    ],
  };
}
const definitions = [
  "Direct revenue comes only from manual records that name a campaign, less refunds that name it. RevenueCat sales do not carry a campaign.",
  "Estimated revenue gives each campaign its share of this month's first payments, using people who finished the PostHog funnel. It is not proof that a campaign caused a sale.",
  "Return on spend is campaign revenue divided by cost. Return on investment subtracts cost first.",
  "To add an individual campaign cost, use Finance → Records & imports, choose the Marketing type and then the campaign.",
];
export const marketingActions = {
  "campaign-template": campaignFromTemplate,
  "campaign-link": addLink,
  "campaign-review": saveNote,
};
