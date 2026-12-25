import {
  addLink,
  campaignFromTemplate,
  campaignResults,
  channelResults,
  saveNote,
  templates,
} from "./attribution.js";
import { ratio } from "./money.js";
import { field, file, nameOf, products, title } from "./view-kit.js";

export function marketingView(db, { month, product }) {
  if (!product) {
    const rows = products(db).map((p) => [p, campaignResults(db, p.id, month)]);
    return {
      cards: [],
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
  const r = campaignResults(db, product, month);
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
  return {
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
    ],
    tables: [
      {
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
      {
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
        title: "Traffic with unrecognized identifiers",
        columns: [["Identifier"], ["People", "n"], ["Conversions", "n"]],
        rows: r.unknown.map(([name, c]) => [name, c.people, c.conversions]),
      },
      {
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
        note: "The campaign is its name or identifier. Other currencies need a saved exchange rate. Each day's cost is kept once in Finance, and a later report for the same day corrects it.",
      },
      options.length && {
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
