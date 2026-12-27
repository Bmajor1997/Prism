import {
  choices,
  day,
  field,
  file,
  nameOf,
  pageOf,
  productField,
  products,
  title,
  monthName,
  usdText,
} from "./view-kit.js";
import { emailActions, emailView } from "./email-views.js";
import { publishingActions, publishingView } from "./publishing-views.js";
import { goalActions, goalsView, goalSummary } from "./goal-views.js";
import { briefingActions, briefingsView } from "./briefing-views.js";
import { marketingActions, marketingView } from "./marketing-views.js";
import {
  attentionTable,
  behaviorView,
  historyTable,
  feedbackView,
  sectionTables,
  healthView,
  releasesView,
  comparisonView,
  productActions,
} from "./product-views.js";
import { categories, costSummary, remove_usage, setBudget } from "./costs.js";
import {
  categoryTotals,
  profitAndLoss,
  profitHistory,
  readPlan,
  basisFor,
  saveBasis,
  savePlan,
  unitEconomics,
} from "./profit.js";
import { details, sources } from "./provider-details.js";
import { sourceBlock, sourceForms, sourceStatus } from "./report-status.js";
import { importActions } from "./imports.js";
import { contactActions, contactsView } from "./contact-views.js";
import { forecast } from "./planning.js";
import { addRecord, removeRecord, revenueTypes, saveRate } from "./records.js";
import { remove_payout } from "./finance.js";
import { discrepancies, resolveLine, reconcile } from "./bank.js";
import {
  cohorts,
  latest,
  loadEvents,
  subscriptionMetrics,
} from "./subscription-metrics.js";
import { parseCents, ratio, shiftMonth, validMonth } from "./money.js";

const show = (n) => (n === null ? "Unknown" : (n * 100).toFixed(1) + "%");
const economics = (u, p) => [
  ["Net revenue per subscription", u.revenuePerSubscriber, "usd"],
  ["Total cost per subscription", u.costPerSubscriber, "usd"],
  ["Contribution per subscription", u.contributionPerSubscriber, "usd"],
  ["Contribution margin", p.contribution, "pct"],
  ["Customer acquisition cost", u.cac, "usd"],
  ["Customer lifetime value", u.lifetime, "usd"],
  ["Break-even monthly net revenue", u.breakEvenRevenue, "usd"],
];
function profitView(db, { month, product, now }) {
  const p = profitAndLoss(db, month, product);
  const history = profitHistory(db, month, product);
  const before = history.at(-2);
  const moved = (key, lower) =>
    p[key] !== null && before[key] > 0
      ? { change: (p[key] - before[key]) / before[key], lower }
      : null;
  const subs = subscriptionMetrics(loadEvents(db, product), month);
  const u = unitEconomics(p, subs);
  const lines = [
    ["Gross revenue", p.revenue],
    ["Refunds", p.revenue === null ? null : -p.refunds],
    ["Sales tax collected", p.revenue === null ? null : -p.tax],
    ["Net revenue", p.net],
    ["Store and payment fees · " + p.feeSource, -p.fees],
    ["Estimated proceeds", p.proceeds],
    ["Direct costs", -p.direct],
    ["Gross profit", p.grossProfit],
    ["Marketing", -p.marketing],
    ["Operating costs", -p.operating],
    ["Shared business costs", -p.allocated],
    ["Estimated operating profit", p.profit],
  ].map(([name, cents]) => [name, cents === null ? null : cents || 0]);
  const tables = [
    {
      title: "Profit statement",
      columns: [["Line"], ["Amount", "usd"]],
      rows: lines,
    },
    {
      title: "Revenue by type",
      columns: [["Type"], ["Gross revenue", "usd"]],
      rows: p.streams
        ? Object.entries(p.streams).map(([k, n]) => [
            k === "other" ? "Not classified" : title(k),
            n,
          ])
        : [],
    },
    {
      title: "Unit economics",
      columns: [["Measure"], ["Value", "usd"]],
      rows: [
        ["Net revenue per subscription", u.revenuePerSubscriber],
        ["Total cost per subscription", u.costPerSubscriber],
        ["Contribution per subscription", u.contributionPerSubscriber],
        ["Customer acquisition cost", u.cac],
        ["Customer lifetime value", u.lifetime],
        ["Break-even monthly net revenue", u.breakEvenRevenue],
      ],
    },
    {
      title: "Twelve-month performance",
      columns: [
        ["Month"],
        ["Gross revenue", "usd"],
        ["Proceeds", "usd"],
        ["Costs", "usd"],
        ["Operating profit", "usd"],
        ["Margin", "pct"],
      ],
      rows: [...history]
        .reverse()
        .map((h) => [
          h.month,
          h.revenue,
          h.proceeds,
          h.costs,
          h.profit,
          h.margin,
        ]),
    },
  ];
  if (!product)
    tables.splice(1, 0, {
      title: "Product performance",
      columns: [
        ["Product"],
        ["Gross revenue", "usd"],
        ["Share of revenue", "pct"],
        ["Costs and fees", "usd"],
        ["Operating profit", "usd"],
        ["Margin", "pct"],
        ["Source"],
      ],
      rows: p.rows.map((r) => [
        nameOf(db, r.product),
        r.revenue,
        ratio(r.revenue, p.revenue),
        r.costs + r.fees,
        r.profit,
        r.margin,
        title(r.basis),
      ]),
    });
  const basis = product && basisFor(db, product);
  const totals = [
    "Gross revenue",
    "Estimated proceeds",
    "Gross profit",
    "Estimated operating profit",
  ];
  const spent = categoryTotals(p.categories);
  const measured = history.filter((h) => h.revenue !== null || h.costs).length;
  return {
    visuals: [
      {
        type: "trend",
        half: true,
        title: "Revenue and operating profit",
        note:
          "Twelve months. A gap means no revenue was recorded." +
          (month === day(now).slice(0, 7)
            ? " The last month is still in progress."
            : ""),
        labels: history.map((h) => h.month),
        series: [
          { name: "Gross revenue", values: history.map((h) => h.revenue) },
          { name: "Operating profit", values: history.map((h) => h.profit) },
        ],
        unit: "usd",
      },
      {
        type: "waterfall",
        half: true,
        title: "From revenue to profit",
        note: "This month. Each step is taken from the total above it.",
        rows: lines
          .filter(
            ([name, n]) =>
              totals.includes(name) || (n && name !== "Net revenue"),
          )
          .map(([name, n]) => [name.split(" · ")[0], n, totals.includes(name)]),
        empty: "No revenue is recorded for this month, so profit is unknown.",
      },
      {
        type: "bars",
        half: true,
        title: "Costs by category",
        note: "This month, without store fees and refunds.",
        // The business view already lists shared invoices by category.
        rows: [
          ...spent.slice(0, 8),
          ...(product && p.allocated
            ? [["Shared business costs", p.allocated]]
            : []),
        ].map(([name, n]) => [
          title(name),
          n,
          show(ratio(n, p.costs)) + " of costs",
        ]),
        unit: "usd",
        empty: "No costs are recorded for this month.",
      },
      product
        ? {
            type: "facts",
            half: true,
            title: "Unit economics",
            rows: economics(u, p),
          }
        : {
            type: "bars",
            half: true,
            title: "Operating profit by product",
            note: "Each product counts its selected revenue source.",
            rows: p.rows
              .toSorted(
                (a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity),
              )
              .map((r) => [
                nameOf(db, r.product),
                r.profit,
                r.margin === null
                  ? "No revenue recorded"
                  : show(r.margin) + " margin",
              ]),
            unit: "usd",
          },
      measured > 1 && {
        type: "trend",
        half: true,
        title: "Contribution margin",
        note: "The share of net revenue left after fees and direct costs.",
        labels: history.map((h) => h.month),
        series: [
          {
            name: "Contribution margin",
            values: history.map((h) => h.contribution),
          },
        ],
        unit: "pct",
      },
      !product && {
        type: "facts",
        half: true,
        title: "Unit economics",
        rows: economics(u, p),
      },
    ],
    cards: [
      [
        "Gross revenue",
        p.revenue,
        "usd",
        moved("revenue") ? "" : "No prior comparison",
        moved("revenue"),
      ],
      [
        "Costs and fees",
        p.costs + p.fees || null,
        "usd",
        "Without refunds and tax",
      ],
      ["Estimated proceeds", p.proceeds, "usd", "After refunds, tax and fees"],
      ["Gross profit", p.grossProfit, "usd", "After direct costs"],
      [
        "Operating profit",
        p.profit,
        "usd",
        p.margin === null
          ? "Before income tax"
          : (p.margin * 100).toFixed(1) + "% margin · before income tax",
        moved("profit"),
      ],
      [
        "Break-even subscriptions",
        u.breakEvenSubscribers,
        "n",
        "At this month's contribution",
      ],
    ],
    tables,
    forms: product
      ? [
          {
            action: "revenue-basis",
            title: "Choose revenue source",
            submit: "Save source",
            fields: [
              { name: "product", type: "hidden", value: product },
              field("basis", "Count revenue from", "select", {
                options: [
                  ["manual", "Manual records"],
                  ["provider", "RevenueCat records"],
                ],
                value: basis.basis,
              }),
            ],
          },
        ]
      : [],
    alerts: [
      p.unresolved &&
        "Attention: a product has both manual and RevenueCat revenue. Only its selected source is counted. Open the product to choose one.",
      p.taxUnknown &&
        "Some RevenueCat sales have no tax detail, so their tax is not subtracted. Importing the same history again fills it in when RevenueCat provides it.",
      p.feeSource === "Not recorded" &&
        p.revenue !== null &&
        "No store or payment fees are recorded for this month. Profit may be overstated.",
    ],
    notes: [
      "Each product counts revenue from one source, so the same sale is never added twice. Payouts are cash movements and are not revenue.",
      "Direct costs are hosting, AI, storage and email. Provider fees and tax are estimates unless a payout statement is recorded.",
      "Unit economics use observed active subscriptions. Lifetime value needs full-month coverage, at least 20 opening subscriptions and some churn.",
    ],
  };
}

function planningView(db, { month, product, now }) {
  const current = day(now).slice(0, 7);
  const closed = month < current ? month : shiftMonth(current, -1);
  const history = profitHistory(db, closed, product, 6);
  const revenue = forecast(history.map((h) => h.revenue));
  const costs = forecast(
    history.map((h) => (h.costs + h.fees ? h.costs + h.fees : null)),
  );
  // Refunds and collected tax never stay with the business.
  const received = forecast(
    history.map((h) => h.net),
    3,
    true,
  );
  const plan = readPlan(db);
  const names = ["low", "expected", "high"];
  const rows = Array.from({ length: 3 }, (_, i) => [
    shiftMonth(closed, i + 1),
    ...names.map((k) => revenue?.[i][k] ?? null),
    ...names.map((k) => costs?.[i][k] ?? null),
  ]);
  // The balance is known on one date, so the projection starts there. The month
  // it falls in counts only its remaining days.
  const known = !product && plan.cash !== null ? plan.cash_date : null;
  const outdated =
    known !== null && known < day(Date.parse(rows[0][0] + "-01") - 31 * 864e5);
  let balance = known === null || outdated ? null : plan.cash;
  const cash = rows.map((r, i) => {
    let net = !received || !costs ? null : received[i].expected - r[5];
    if (known !== null && r[0] < known.slice(0, 7))
      return [r[0], net, null, null];
    if (net !== null && known?.startsWith(r[0])) {
      const days = new Date(
        Date.parse(shiftMonth(r[0], 1) + "-01") - 864e5,
      ).getUTCDate();
      net = Math.round((net * (days - Number(known.slice(8)))) / days);
    }
    const reserve =
      net === null
        ? null
        : Math.round((Math.max(0, net) * plan.tax_bps) / 10000);
    balance = balance === null || net === null ? null : balance + net - reserve;
    return [r[0], net, reserve, balance];
  });
  const templates = db
    .prepare("SELECT * FROM recurring_expenses WHERE (?='' OR product=?)")
    .all(product, product);
  const upcoming = [1, 2, 3].flatMap((i) => {
    const m = shiftMonth(current, i);
    return templates
      .filter((t) => t.starts <= m && (!t.ends || t.ends >= m))
      .map((t) => [
        m,
        nameOf(db, t.product),
        t.name,
        title(t.category),
        t.cents,
      ]);
  });
  const last = history.at(-1);
  const subs = subscriptionMetrics(loadEvents(db, product), closed, now);
  const fixed = last.costs - last.direct;
  const past = (key) => history.map((h) => h[key]);
  const ahead = (list, key) => rows.map((_, i) => list?.[i][key] ?? null);
  const nothing = history.map(() => null);
  const needs =
    "A forecast needs at least three closed months in a row. Record earlier months or wait for the next one to close.";
  return {
    groups: ["Forecast", "Simulator"],
    cards: rows.length
      ? [
          [
            "Expected revenue",
            rows[0][2],
            "usd",
            "Forecast for " + monthName(rows[0][0]),
          ],
          [
            "Expected costs",
            rows[0][5],
            "usd",
            "Forecast for " + monthName(rows[0][0]),
          ],
          [
            "Expected net cash",
            cash[0][1],
            "usd",
            "After refunds, tax and costs",
          ],
          [
            "Projected balance",
            cash.at(-1)[3],
            "usd",
            cash.at(-1)[3] === null
              ? "Enter your cash balance to project it"
              : "At the end of " + monthName(rows.at(-1)[0]),
          ],
        ]
      : [],
    visuals: [
      {
        type: "trend",
        half: true,
        title: "Revenue forecast",
        note: "Solid is recorded. Dashed is a forecast, and the shaded area is its likely range.",
        labels: [...history.map((h) => h.month), ...rows.map((r) => r[0])],
        series: [
          {
            name: "Gross revenue",
            values: [...past("revenue"), ...ahead(revenue, "expected")],
            low: [...nothing, ...ahead(revenue, "low")],
            high: [...nothing, ...ahead(revenue, "high")],
            projected: history.length,
          },
        ],
        unit: "usd",
      },
      {
        type: "trend",
        half: true,
        title: "Cost forecast",
        note: "Costs and fees, drawn the same way.",
        labels: [...history.map((h) => h.month), ...rows.map((r) => r[0])],
        series: [
          {
            name: "Costs and fees",
            color: 1,
            values: [
              ...history.map((h) => h.costs + h.fees || null),
              ...ahead(costs, "expected"),
            ],
            low: [...nothing, ...ahead(costs, "low")],
            high: [...nothing, ...ahead(costs, "high")],
            projected: history.length,
          },
        ],
        unit: "usd",
      },
      {
        type: "bars",
        title: "Expected net cash each month",
        note: "Before the planning tax reserve.",
        rows: cash.map(([m, net, reserve, left]) => [
          m,
          net,
          [
            reserve && "Reserve " + usdText(reserve),
            left !== null && "Balance " + usdText(left),
          ]
            .filter(Boolean)
            .join(" · "),
        ]),
        unit: "usd",
        empty: needs,
      },
      {
        type: "simulator",
        group: "Simulator",
        tax: plan.tax_bps / 100,
        // Offered as a starting point. The simulation itself reads no records.
        recorded: {
          month: closed,
          subscribers: subs?.active ?? null,
          added: subs?.new ?? null,
          churn:
            subs?.churn == null ? null : Number((subs.churn * 100).toFixed(1)),
          fixed: fixed ? Number((fixed / 100).toFixed(2)) : null,
        },
      },
    ],
    tables: [
      {
        title: "Three-month forecast",
        columns: [
          ["Month"],
          ["Revenue, worst", "usd"],
          ["Revenue, expected", "usd"],
          ["Revenue, best", "usd"],
          ["Costs, low", "usd"],
          ["Costs, expected", "usd"],
          ["Costs, high", "usd"],
        ],
        rows,
      },
      {
        title: "Cash flow forecast",
        columns: [
          ["Month"],
          ["Expected net cash", "usd"],
          ["Planning tax reserve", "usd"],
          ["Projected balance", "usd"],
        ],
        rows: cash,
      },
      {
        title: "Upcoming recurring expenses",
        columns: [
          ["Month"],
          ["Product"],
          ["Expense"],
          ["Category"],
          ["Amount", "usd"],
        ],
        rows: upcoming,
      },
    ],
    forms: [
      {
        action: "finance-plan",
        title: "Set cash and tax reserve",
        submit: "Save planning settings",
        fields: [
          field("tax", "Tax reserve (% of expected profit)", "number", {
            value: plan.tax_bps / 100,
            min: 0,
            step: "any",
          }),
          field("cash", "Cash available today (USD)", "text", {
            required: false,
            value: plan.cash === null ? "" : (plan.cash / 100).toFixed(2),
          }),
        ],
      },
    ],
    alerts: [
      !revenue && needs,
      outdated &&
        "The saved cash balance is from " +
          known +
          ". Enter today's balance to project it.",
    ],
    notes: [
      known !== null &&
        "The projected balance starts from the cash entered on " +
          known +
          ". The month it was entered counts only the days that remained.",
      "Expected net cash is revenue after refunds and tax, less costs and fees.",
      "Forecasts, not results. They extend the trend of up to six consecutive closed months ending " +
        closed +
        ". At least three are required. Worst and best are one prediction error either side.",
      "The tax reserve is a planning estimate chosen by you. It is not a tax calculation.",
      "Cash flow assumes revenue is received and costs are paid in the month recorded. Store payouts usually arrive later.",
      "Simulations use only the values in the form and save nothing. Worst case lowers new subscribers by 30% and raises churn by 30%. Best case does the opposite.",
    ],
  };
}

const spans = {
  "": "This month",
  3: "Last 3 months",
  12: "Last 12 months",
  all: "All dates",
};
const orders = {
  newest: ["Newest first", "e.date DESC,e.id"],
  oldest: ["Oldest first", "e.date,e.id"],
  largest: ["Largest amount", "e.cents DESC,e.id"],
  smallest: ["Smallest amount", "e.cents,e.id"],
};
const choice = (query, name, list) => {
  const v = query.get(name) ?? "";
  return Object.hasOwn(list, v) ? v : Object.keys(list)[0];
};
function recordsView(db, { month, product, query, now }) {
  const p = profitAndLoss(db, month, product);
  const costs = costSummary(db, month, product);
  const text = (query.get("q") ?? "").trim().slice(0, 100);
  const span = choice(query, "span", { "": 1, ...spans });
  const order = choice(query, "order", orders);
  const kind = ["revenue", "expense"].includes(query.get("kind"))
    ? query.get("kind")
    : "";
  const category = [...revenueTypes, ...categories, "none"].includes(
    query.get("category"),
  )
    ? query.get("category")
    : "";
  const filtered = text || span || kind || category;
  const from =
    span === "all" ? "" : shiftMonth(month, span ? 1 - Number(span) : 0);
  // A recurring expense takes its category and name from its template.
  const where = `FROM entries e LEFT JOIN entry_details d ON d.entry=e.id
 LEFT JOIN recurring_posts rp ON rp.entry=e.id LEFT JOIN recurring_expenses t ON t.id=rp.template
 WHERE (?='' OR e.product=?) AND e.date>=? AND e.date<=? AND (?='' OR e.kind=?)
 AND (?='' OR COALESCE(d.category,t.category,'none')=?) AND (?='' OR instr(lower(COALESCE(d.description,t.name,'')),lower(?)))`;
  const values = [
    product,
    product,
    from,
    span === "all" ? "9999" : month + "-31",
    kind,
    kind,
    category,
    category,
    text,
    text,
  ];
  const found = db
    .prepare(
      `SELECT count(*) n,COALESCE(sum(CASE WHEN e.kind='revenue' THEN e.cents END),0) revenue,COALESCE(sum(CASE WHEN e.kind='expense' THEN e.cents END),0) expense ${where}`,
    )
    .get(...values);
  const page = pageOf(query, "records", found.n, 50);
  const recent = db
    .prepare(
      `SELECT e.*,COALESCE(d.category,t.category) category,COALESCE(d.description,t.name) description,d.original_currency,d.original_cents,d.rate_source,
 EXISTS(SELECT 1 FROM bank_lines b WHERE b.state='entry' AND b.target=e.id) bank ${where} ORDER BY ${orders[order][1]} LIMIT 50 OFFSET ?`,
    )
    .all(...values, page.offset);
  const recurring = new Set(
    db
      .prepare("SELECT entry FROM recurring_posts")
      .all()
      .map((r) => r.entry),
  );
  const listed = (table, name, order) => {
    const where = `FROM ${table} WHERE date LIKE ? AND (?='' OR product=?)`;
    const values = [month + "%", product, product];
    const { n } = db.prepare("SELECT count(*) n " + where).get(...values);
    const page = pageOf(query, name, n, 50);
    const rows = db
      .prepare(
        `SELECT * ${where} ORDER BY date DESC,${order} LIMIT 50 OFFSET ?`,
      )
      .all(...values, page.offset);
    return [rows, page];
  };
  const [usage, usagePage] = listed("cost_usage", "usage", "id");
  const [payouts, payoutPage] = listed("payouts", "payouts", "reference");
  const campaigns = db
    .prepare("SELECT id,name FROM campaigns WHERE product=?")
    .all(product);
  const types = [
    ...revenueTypes.map((c) => ["revenue:" + c, "Revenue · " + title(c)]),
    ...categories.map((c) => ["expense:" + c, "Expense · " + title(c)]),
  ];
  const today = day(now);
  const spent = categoryTotals(p.recorded);
  const history = Array.from({ length: 12 }, (_, i) =>
    shiftMonth(month, i - 11),
  );
  const repeats = new Map(
    db
      .prepare(
        "SELECT substr(e.date,1,7) month,sum(e.cents) cents FROM entries e JOIN recurring_posts r ON r.entry=e.id WHERE (?='' OR e.product=?) GROUP BY 1",
      )
      .all(product, product)
      .map((r) => [r.month, r.cents]),
  );
  const all = new Map(
    db
      .prepare(
        "SELECT substr(date,1,7) month,sum(cents) cents FROM entries WHERE kind='expense' AND (?='' OR product=?) GROUP BY 1",
      )
      .all(product, product)
      .map((r) => [r.month, r.cents]),
  );
  const source = (r) =>
    recurring.has(r.id)
      ? "Recurring expense"
      : r.bank
        ? "Bank statement"
        : r.description?.startsWith("Advertising · ")
          ? "Advertising import"
          : "Entered or imported";
  const group = "Spending and budgets";
  return {
    groups: ["Ledger", group],
    cards: [
      [
        "Records found",
        found.n,
        "n",
        span === "all" ? "All dates" : spans[span],
      ],
      ["Revenue", found.n ? found.revenue : null, "usd", "In these records"],
      ["Expenses", found.n ? found.expense : null, "usd", "In these records"],
    ],
    filters: {
      reset: { records: 1 },
      fields: [
        field("q", "Search descriptions", "search", {
          required: false,
          maxlength: 100,
          value: text,
        }),
        field("span", "Dates", "select", {
          required: false,
          options: ["", "3", "12", "all"].map((k) => [k, spans[k]]),
          value: span,
        }),
        field("kind", "Type", "select", {
          required: false,
          options: [
            ["", "Revenue and expenses"],
            ["revenue", "Revenue"],
            ["expense", "Expenses"],
          ],
          value: kind,
        }),
        field("category", "Category", "select", {
          required: false,
          options: [
            ["", "All categories"],
            ...choices([...new Set([...revenueTypes, ...categories])]),
            ["none", "Not classified"],
          ],
          value: category,
        }),
        field("order", "Order", "select", {
          options: Object.entries(orders).map(([k, [name]]) => [k, name]),
          value: order,
        }),
      ],
    },
    visuals: [
      {
        type: "bars",
        half: true,
        group,
        title: "Expenses by category",
        note: "This month, with fees and refunds.",
        rows: spent.slice(0, 8).map(([c, n]) => [title(c), n]),
        unit: "usd",
        empty: "No expenses are recorded for this month.",
      },
      {
        type: "bars",
        half: true,
        group,
        title: "Budget used",
        note: "Actual spending against each monthly budget.",
        rows: costs.budgets.map((b) => [
          b.scope === "prism" ? "Shared business costs" : nameOf(db, b.scope),
          ratio(b.actual, b.cents),
          b.actual > b.cents
            ? usdText(b.actual - b.cents) + " over budget"
            : usdText(b.cents - b.actual) + " left",
          b.actual > b.cents ? "-over" : 0,
        ]),
        unit: "pct",
        empty: "No budgets are set for this month.",
      },
      {
        type: "trend",
        group,
        title: "Recurring and other expenses",
        note: "Recurring expenses are the ones Prism records for you each month.",
        labels: history,
        series: [
          {
            name: "Recurring",
            kind: "bar",
            values: history.map(
              (m) => repeats.get(m) ?? (all.has(m) ? 0 : null),
            ),
          },
          {
            name: "Other",
            kind: "bar",
            values: history.map((m) =>
              all.has(m) ? all.get(m) - (repeats.get(m) ?? 0) : null,
            ),
          },
        ],
        unit: "usd",
      },
    ],
    tables: [
      {
        group,
        title: "Expenses by category",
        columns: [["Category"], ["Amount", "usd"], ["Share", "pct"]],
        rows: categoryTotals(p.recorded).map(([c, n]) => [
          title(c),
          n,
          ratio(
            n,
            p.recorded.reduce((a, r) => a + r.cents, 0),
          ),
        ]),
      },
      {
        group,
        title: "Budget variance",
        columns: [
          ["Budget"],
          ["Budgeted", "usd"],
          ["Actual", "usd"],
          ["Remaining", "usd"],
          ["Used", "pct"],
        ],
        rows: costs.budgets.map((b) => [
          b.scope === "prism" ? "Shared business costs" : nameOf(db, b.scope),
          b.cents,
          b.actual,
          b.cents - b.actual,
          ratio(b.actual, b.cents),
        ]),
      },
      {
        title: (span ? "Records" : "Records this month") + page.label,
        pager: page.pager,
        open: true,
        empty: filtered
          ? "No records match these filters."
          : "No records for this month. Add one or import a file.",
        columns: [
          ["Date"],
          ["Product"],
          ["Type"],
          ["Category"],
          ["Description"],
          ["Amount", "usd"],
          ["Source"],
          ["Original"],
          ["Exchange rate"],
          ["Action", "act"],
        ],
        rows: recent.map((r) => [
          r.date,
          nameOf(db, r.product),
          title(r.kind),
          r.category ? title(r.category) : "Not classified",
          r.description ?? "",
          r.cents,
          source(r),
          r.original_currency
            ? r.original_currency + " " + (r.original_cents / 100).toFixed(2)
            : "",
          r.rate_source ?? "",
          [
            "remove",
            {
              id: r.id,
              lock: ["id"],
              title: `Remove ${r.date} · ${title(r.kind)} · $${(r.cents / 100).toFixed(2)}`,
            },
            "Remove",
          ],
        ]),
      },
      usage.length && {
        title: "Usage costs this month" + usagePage.label,
        pager: usagePage.pager,
        columns: [
          ["Date"],
          ["Cost of"],
          ["Category"],
          ["Supplier"],
          ["Reference"],
          ["Amount", "usd"],
          ["Action", "act"],
        ],
        rows: usage.map((r) => [
          r.date,
          r.product ? nameOf(db, r.product) : "Shared business costs",
          title(r.category),
          r.supplier,
          r.reference,
          r.cents,
          [
            "remove-usage",
            {
              id: r.id,
              lock: ["id"],
              title: `Remove ${r.supplier} · ${r.reference} · ${usdText(r.cents)}`,
            },
            "Remove",
          ],
        ]),
      },
      payouts.length && {
        title: "Payouts this month" + payoutPage.label,
        pager: payoutPage.pager,
        columns: [
          ["Date"],
          ["Product"],
          ["Reference"],
          ["Payout", "usd"],
          ["Fees", "usd"],
          ["Action", "act"],
        ],
        rows: payouts.map((r) => [
          r.date,
          nameOf(db, r.product),
          r.reference,
          r.cents,
          r.fees,
          [
            "remove-payout",
            {
              product: r.product,
              reference: r.reference,
              lock: ["product", "reference"],
              title: `Remove payout ${r.reference} · ${usdText(r.cents)}`,
            },
            "Remove",
          ],
        ]),
      },
    ],
    forms: [
      {
        action: "record-add",
        primary: true,
        title: "Add categorized record",
        submit: "Save categorized record",
        fields: [
          productField(db, product),
          field("type", "Type", "select", { options: types }),
          field("amount", "Amount"),
          field("currency", "Currency", "text", {
            value: "USD",
            pattern: "[A-Z]{3}",
            hint: "Three-letter code",
          }),
          field("date", "Date", "date", { value: today }),
          field("description", "Description", "text", { required: false }),
          field("reference", "Reference", "text", {
            required: false,
            hint: "Prevents recording the same item twice",
          }),
          campaigns.length &&
            field("campaign", "Marketing campaign", "select", {
              required: false,
              options: [["", "None"], ...campaigns.map((c) => [c.id, c.name])],
            }),
        ].filter(Boolean),
      },
      {
        action: "records-import",
        import: "records-import",
        columns: ["date", "type", "amount", "category"],
        optional: ["currency", "description", "reference"],
        title: "Import revenue or expenses",
        submit: "Import records",
        fields: [productField(db, product), file("CSV file")],
        note: "Each row is one sale or one cost. Type is revenue or expense.",
      },
      {
        action: "budget-set",
        group,
        primary: true,
        title: "Set monthly budget",
        submit: "Save budget",
        fields: [
          field("scope", "Budget for", "select", {
            options: [
              ["", "Shared business costs"],
              ...products(db).map((p) => [p.id, p.name]),
            ],
            required: false,
            value: product,
          }),
          field("month", "Month", "month", { value: month }),
          field("amount", "Budget (USD)"),
        ],
      },
      {
        action: "rate-save",
        title: "Save exchange rate",
        submit: "Save rate",
        fields: [
          field("currency", "Currency", "text", {
            pattern: "[A-Z]{3}",
            hint: "Three-letter code",
          }),
          field("date", "Rate date", "date", { value: today }),
          field("usd", "USD for one unit", "number", { step: "any", min: 0 }),
          field("source", "Source"),
        ],
      },
      {
        key: "remove",
        row: true,
        danger: true,
        action: "record-remove",
        title: "Remove a record",
        submit: "Remove record",
        fields: [
          { name: "id", type: "hidden", value: "" },
          field("confirm", "Permanently remove this record", "checkbox", {
            value: "remove",
          }),
        ],
      },
      {
        key: "remove-usage",
        row: true,
        danger: true,
        action: "usage-remove",
        title: "Remove a usage cost",
        submit: "Remove cost",
        fields: [
          { name: "id", type: "hidden", value: "" },
          field(
            "confirm",
            "Permanently remove this cost and its split between products",
            "checkbox",
            { value: "remove" },
          ),
        ],
      },
      {
        key: "remove-payout",
        row: true,
        danger: true,
        action: "payout-remove",
        title: "Remove a payout",
        submit: "Remove payout",
        fields: [
          { name: "product", type: "hidden", value: "" },
          { name: "reference", type: "hidden", value: "" },
          field(
            "confirm",
            "Permanently remove this payout and unmatch its bank deposit",
            "checkbox",
            { value: "remove" },
          ),
        ],
      },
    ].filter(Boolean),
    notes: [
      "Totals are USD. Other currencies keep their original amount and are converted with your saved rate from the 35 days before the record.",
      "To correct a usage cost or payout, remove it and record it again. Removing a recurring expense here removes that month only, and the month can be posted again.",
      "Importing the same file again adds nothing. Records without a reference are matched by their full content.",
    ],
  };
}

// The two accounts of the same sales, side by side and never added up.
function sourceRows(db, month, product) {
  const total = (sql, id) => db.prepare(sql).get(id, month + "%").n;
  return products(db)
    .filter((p) => !product || p.id === product)
    .map((p) => {
      const { basis, unresolved } = basisFor(db, p.id);
      return {
        id: p.id,
        name: p.name,
        basis,
        unresolved,
        manual: total(
          "SELECT sum(cents) n FROM entries WHERE kind='revenue' AND product=? AND date LIKE ?",
          p.id,
        ),
        provider: total(
          "SELECT sum(cents) n FROM provider_ledger WHERE kind='revenue' AND product=? AND date LIKE ?",
          p.id,
        ),
      };
    });
}
function bankView(db, { month, product, query, now }) {
  const all = db
    .prepare(
      `SELECT count(*) lines,COALESCE(sum(state='open'),0) unresolved,
 sum(CASE WHEN currency='USD' AND cents>0 THEN cents END) received FROM bank_lines WHERE date LIKE ?`,
    )
    .get(month + "%");
  const page = pageOf(query, "lines", all.lines, 50);
  // Unresolved lines come first because they are the ones that need a decision.
  const lines = db
    .prepare(
      "SELECT * FROM bank_lines WHERE date LIKE ? ORDER BY state<>'open',date DESC,id LIMIT 50 OFFSET ?",
    )
    .all(month + "%", page.offset);
  const issues = discrepancies(db, month, product, now);
  const r = reconcile(db, month, product);
  const left = (p) => ({
    name: nameOf(db, p.product),
    detail: "Payout " + p.reference + " · " + (p.paid ?? p.date),
    amount: ["USD", p.due ?? p.cents],
  });
  const right = (l) => ({
    name: l.description,
    detail: l.account + " · " + l.date,
    amount: [l.currency ?? "USD", l.cents],
  });
  const late = new Set(
    issues
      .filter((i) => i.kind === "Payout not found in bank")
      .map((i) => i.product + "|" + i.detail),
  );
  const missing = r.alone.filter(
    (p) => late.has(p.product + "|" + p.reference) && !r.fits(p),
  );
  const match = (l, p, text) => [
    "match",
    {
      id: l.id,
      resolution: "payout:" + p.product + ":" + p.reference,
      title: `Match ${usdText(l.cents)} from ${l.date} to ${nameOf(db, p.product)} ${p.reference}`,
    },
    text,
  ];
  const offer = (l, list) =>
    list.map((p) =>
      match(l, p, `Match ${nameOf(db, p.product)} ${p.reference}`),
    );
  const ignore = (l) => [
    "ignore",
    { id: l.id, title: "Ignore " + l.description },
    "Ignore",
  ];
  const listed = 100;
  const pairs = [
    ...r.suggested.map(({ line, payout, others }) => ({
      left: left(payout),
      right: right(line),
      status: [
        others.length ? "Several payouts fit" : "Suggested",
        others.length ? "warn" : "accent",
      ],
      actions: [match(line, payout, "Confirm match"), ...offer(line, others)],
    })),
    ...r.crowded.map(({ line, others }) => ({
      left: null,
      gap: "The payouts with this amount are suggested for closer deposits",
      right: right(line),
      status: ["Unmatched", "warn"],
      actions: [...offer(line, others), ignore(line)],
    })),
    ...r.alone.map((p) => ({
      left: left(p),
      right: null,
      gap: missing.includes(p)
        ? "No deposit found"
        : r.fits(p)
          ? "The deposit with this amount is suggested for another payout"
          : "No deposit yet, or no statement covers this date",
      status: missing.includes(p) ? ["Missing", "bad"] : ["Pending", "warn"],
      actions: [],
    })),
    ...r.loose.slice(0, listed).map((l) => ({
      left: null,
      gap: "No payout has this amount near this date",
      right: right(l),
      status: ["Unmatched", "warn"],
      actions: [ignore(l)],
    })),
    ...r.matched.map((m) => ({
      left: left(m),
      right: right(m),
      status: ["Matched", "good"],
      actions: [["reopen", { id: m.id, title: "Undo this match" }, "Undo"]],
    })),
  ];
  const sum = (list) => list.reduce((n, p) => n + p.cents, 0);
  const sourcesOf = sourceRows(db, month, product);
  return {
    cards: [
      ["Cash received", all.received, "usd", "Imported USD bank deposits"],
      [
        "Unresolved transactions",
        all.lines ? all.unresolved : null,
        "n",
        "Imported for this month",
      ],
      [
        "Payouts waiting",
        r.waiting.length || r.settled.n ? sum(r.waiting) : null,
        "usd",
        r.waiting.length
          ? r.waiting.length + " without a confirmed deposit"
          : r.settled.n
            ? "Every payout this month is matched"
            : "No payouts are recorded this month",
      ],
      [
        "Discrepancies",
        issues.length,
        "n",
        "Payouts, statements and bank lines",
      ],
    ],
    groups: ["Payouts and deposits", "Bank transactions", "Revenue sources"],
    visuals: [
      {
        type: "split",
        title: "Payouts this month",
        unit: "usd",
        parts: [
          ["Matched to a deposit", r.settled.cents, "", "done"],
          ["Pending", sum(r.waiting) - sum(missing), "", "pending"],
          ["Not found in the bank", sum(missing), "", "over"],
        ],
        empty:
          "No payouts are recorded for this month. Record them under Financial reports.",
      },
      {
        type: "pairs",
        title: "Provider payouts and bank deposits",
        note:
          "A match needs the exact amount within five days. You confirm every match." +
          (r.loose.length > listed || r.matched.length === 100
            ? " Only the newest 100 unmatched and 100 matched deposits are listed here. Totals count all of them, and Bank transactions lists every one."
            : ""),
        heads: ["Provider payout", "Bank deposit"],
        rows: pairs,
        empty:
          "Nothing to reconcile for this month. Import a bank statement to start.",
      },
      {
        type: "list",
        group: "Revenue sources",
        title: "Which record counts as revenue",
        note: "Your own records and RevenueCat describe the same sales. Adding them would count each sale twice, so one source counts for each product. Bank deposits are cash that arrives later, after fees, and never add revenue.",
        items: sourcesOf.map((r) => ({
          name: r.name,
          detail: `Manual ${r.manual === null ? "no records" : usdText(r.manual)} · RevenueCat ${r.provider === null ? "no records" : usdText(r.provider)}`,
          status: r.unresolved
            ? ["Choose a source", "warn"]
            : [
                r.basis === "manual" ? "Manual counts" : "RevenueCat counts",
                "good",
              ],
          actions: [
            [
              "basis",
              {
                product: r.id,
                basis: r.basis,
                lock: ["product"],
                title: "Revenue source for " + r.name,
              },
              "Change source",
            ],
          ],
        })),
        empty: "No products.",
      },
    ],
    tables: [
      {
        title: "Discrepancies",
        columns: [["Issue"], ["Product"], ["Detail"], ["Difference", "usd"]],
        rows: issues.map((i) => [
          i.kind,
          i.product ? nameOf(db, i.product) : "Business",
          i.detail,
          i.cents,
        ]),
      },
      {
        group: "Bank transactions",
        title: "Bank transactions" + page.label,
        pager: page.pager,
        open: true,
        columns: [
          ["Date"],
          ["Account"],
          ["Description"],
          ["Amount", "money"],
          ["Status"],
          ["Decide", "act"],
          ["Record", "act"],
        ],
        rows: lines.map((l) => [
          l.date,
          l.account,
          l.description,
          [l.currency, l.cents],
          l.state === "payout"
            ? "Matched payout " + l.target
            : l.state === "entry"
              ? "Recorded expense"
              : title(l.state),
          l.state === "open"
            ? [
                "ignore",
                { id: l.id, title: "Ignore " + l.description },
                "Ignore",
              ]
            : ["payout", "ignored"].includes(l.state)
              ? [
                  "reopen",
                  { id: l.id, title: "Reopen " + l.description },
                  "Reopen",
                ]
              : null,
          l.state === "open" && l.cents < 0
            ? [
                "expense",
                { id: l.id, title: "Record " + l.description },
                "Record expense",
              ]
            : null,
        ]),
        empty: "No bank transactions are imported for this month.",
      },
    ],
    forms: [
      {
        action: "bank-import",
        import: "bank-import",
        columns: ["date", "description", "amount"],
        primary: true,
        title: "Import bank statement",
        submit: "Import statement",
        fields: [
          field("account", "Account name", "text", {
            hint: "A nickname. Do not enter an account number",
          }),
          field("currency", "Currency", "text", {
            value: "USD",
            pattern: "[A-Z]{3}",
          }),
          file("Statement CSV"),
        ],
        note: "Money out must be negative. Long numbers in descriptions are masked before saving.",
      },
      ...[
        [
          "match",
          "Match a payout",
          "Confirm match",
          "Confirms that this payout arrived in the bank. It does not add revenue.",
        ],
        [
          "ignore",
          "Ignore a transaction",
          "Ignore transaction",
          "It stays listed and can be reopened.",
        ],
        [
          "reopen",
          "Undo a match",
          "Reopen transaction",
          "The transaction goes back to unresolved.",
        ],
      ].map(([key, name, submit, note]) => ({
        key,
        row: true,
        action: "bank-resolve",
        title: name,
        submit,
        note,
        fields: [
          { name: "id", type: "hidden", value: "" },
          { name: "resolution", type: "hidden", value: key },
        ],
      })),
      {
        key: "expense",
        row: true,
        action: "bank-resolve",
        title: "Record bank expense",
        submit: "Record expense",
        fields: [
          { name: "id", type: "hidden", value: "" },
          { name: "resolution", type: "hidden", value: "expense" },
          productField(db, product),
          field("category", "Category", "select", {
            options: choices(categories),
          }),
        ],
        note: "Skip transactions already recorded as an expense or invoice.",
      },
      {
        key: "basis",
        row: true,
        action: "revenue-basis",
        title: "Choose revenue source",
        submit: "Save source",
        fields: [
          { name: "product", type: "hidden", value: product },
          field("basis", "Count revenue from", "select", {
            options: [
              ["manual", "Manual records"],
              ["provider", "RevenueCat records"],
            ],
          }),
        ],
        note: "Only the chosen source counts in every report. The other one stays saved, and you can switch back.",
      },
    ].filter(Boolean),
    notes: [
      "Bank deposits confirm that a payout arrived. They never add revenue.",
      "Long digit sequences in descriptions are masked before saving. Files stay in this workspace and no bank is contacted.",
    ],
  };
}

function observedSubscriptions(db, { month, product, now }) {
  const events = loadEvents(db, product);
  const m = subscriptionMetrics(events, month, now);
  if (!m)
    return {
      cards: [],
      tables: [],
      forms: [],
      alerts: [
        "Subscription history is unavailable for this selection. Connect the RevenueCat webhook under Integrations. Only events received after this feature was installed are counted.",
      ],
      notes: [],
    };
  const before = subscriptionMetrics(events, shiftMonth(month, -1), now);
  const newest = Array.from({ length: 12 }, (_, i) =>
    shiftMonth(month, -i),
  ).map((period) => {
    const r = subscriptionMetrics(events, period, now);
    return [
      period,
      r?.active ?? null,
      r?.new ?? null,
      r?.lost ?? null,
      r?.mrr ?? null,
      r?.churn ?? null,
      r?.revenueChurn ?? null,
    ];
  });
  const versus = (key) =>
    before
      ? "Prior month " + (before[key] ?? "unavailable").toLocaleString("en-US")
      : "No prior month";
  const moved = (key, lower) =>
    before?.[key] > 0 && m[key] !== null
      ? { change: (m[key] - before[key]) / before[key], lower }
      : null;
  const trend = newest.toReversed();
  const labels = trend.map((r) => r[0]);
  const column = (i) => trend.map((r) => r[i]);
  const profit = unitEconomics(profitAndLoss(db, month, product), m);
  const retained = cohorts(events, month, now);
  const converted =
    m.trialConversion === null
      ? null
      : Math.round(m.trialConversion * m.maturedTrials);
  const byProduct = product
    ? []
    : products(db).map((p) => ({
        name: p.name,
        m: subscriptionMetrics(
          events.filter((e) => e.product === p.id),
          month,
          now,
        ),
      }));
  const unknown = "RevenueCat events do not cover this yet.";
  return {
    fresh: latest(events),
    groups: ["Overview", "Retention and churn", "Plans and regions"],
    visuals: [
      {
        type: "trend",
        half: true,
        title: "Monthly recurring revenue",
        note: "Observed at the end of each month. Annual recurring revenue is twelve times this.",
        labels,
        series: [{ name: "MRR", values: column(4) }],
        unit: "usd",
        empty: unknown,
      },
      {
        type: "trend",
        half: true,
        title: "New and lost subscriptions",
        labels,
        series: [
          { name: "New", kind: "bar", values: column(2) },
          { name: "Lost", kind: "bar", values: column(3) },
        ],
        unit: "n",
        empty: unknown,
      },
      {
        type: "trend",
        half: true,
        title: "Active paid subscriptions",
        note: "One customer can hold several.",
        labels,
        series: [{ name: "Active subscriptions", values: column(1) }],
        unit: "n",
        empty: unknown,
      },
      m.cycles.length > 3 || !m.cycles.length
        ? {
            type: "bars",
            half: true,
            title: "Billing cycles",
            rows: m.cycles,
            unit: "n",
          }
        : {
            type: "split",
            half: true,
            title: "Billing cycles",
            note: "Active subscriptions by how often they renew.",
            parts: m.cycles,
            unit: "n",
          },
      !product && {
        type: "bars",
        title: "Recurring revenue by product",
        rows: byProduct.map((p) => [
          p.name,
          p.m?.mrr ?? null,
          p.m
            ? p.m.active.toLocaleString("en-US") + " active"
            : "No events observed",
        ]),
        unit: "usd",
      },
      {
        type: "trend",
        half: true,
        group: "Retention and churn",
        title: "Churn",
        note: "The share of opening subscriptions and recurring revenue lost each month.",
        labels,
        series: [
          { name: "Subscriber churn", values: column(5) },
          { name: "Revenue churn", values: column(6) },
        ],
        unit: "pct",
        empty: "Churn needs events that cover a whole month.",
      },
      {
        type: "funnel",
        half: true,
        group: "Retention and churn",
        title: "Trials that became paid",
        note: "Trials started this month whose trial period has ended.",
        steps:
          converted === null
            ? []
            : [
                { name: "Trials ended", people: m.maturedTrials },
                { name: "Paid", people: converted },
              ],
        empty: "No trial started this month has ended yet.",
      },
      {
        type: "heatmap",
        group: "Retention and churn",
        title: "Retention by starting month",
        note: "The share of new subscriptions still active after each month.",
        columns: [
          "Started",
          "Subscriptions",
          ...Array.from({ length: 6 }, (_, i) => "Month " + i),
        ],
        rows: retained.map((c) => [c.cohort, c.size, ...c.retained]),
        empty: "No subscription start was observed in the last six months.",
      },
      {
        type: "bars",
        half: true,
        group: "Retention and churn",
        title: "Cancellation reasons",
        rows: m.reasons
          .slice(0, 8)
          .map(([r, n]) => [title(r.toLowerCase()), n]),
        unit: "n",
        empty: "No cancellations were observed this month.",
      },
      {
        type: "bars",
        half: true,
        group: "Plans and regions",
        title: "Recurring revenue by plan",
        rows: m.plans
          .slice(0, 8)
          .map((p) => [
            p.plan,
            p.mrr,
            p.active.toLocaleString("en-US") + " active",
          ]),
        unit: "usd",
      },
      {
        type: "bars",
        half: true,
        group: "Plans and regions",
        title: "Active subscriptions by country",
        rows: m.countries.slice(0, 8),
        unit: "n",
      },
    ],
    cards: [
      ["MRR", m.mrr, "usd", "Longer plans spread per month", moved("mrr")],
      ["ARR", m.arr, "usd", "Twelve times MRR"],
      [
        "Active subscriptions",
        m.active,
        "n",
        "Including a store's grace period · " + versus("active"),
      ],
      [
        "Paying customers",
        m.customers,
        "n",
        "Distinct customers with an active subscription",
      ],
      ["New", m.new, "n", versus("new")],
      ["Renewals", m.renewals, "n", versus("renewals")],
      ["Cancellations", m.cancellations, "n", versus("cancellations")],
      [
        "Subscriber churn",
        m.churn,
        "pct",
        m.covered
          ? m.lost + " of " + m.openingActive + " lost"
          : "History starts inside this month",
        null,
        { group: "Retention and churn" },
      ],
      [
        "Revenue churn",
        m.revenueChurn,
        "pct",
        "Lost and downgraded MRR",
        null,
        { group: "Retention and churn" },
      ],
      [
        "Retention",
        m.retention,
        "pct",
        "Of subscriptions active at the start",
        null,
        { group: "Retention and churn" },
      ],
      [
        "Trial conversion",
        m.trialConversion,
        "pct",
        m.maturedTrials + " trials started this month have ended",
        null,
        { group: "Retention and churn" },
      ],
      [
        "Revenue per customer",
        m.revenuePerCustomer,
        "usd",
        "Paid this month, before fees",
      ],
      [
        "Acquisition cost",
        profit.cac,
        "usd",
        "Marketing cost per new subscription",
      ],
      [
        "Lifetime value",
        profit.lifetime,
        "usd",
        profit.lifetime === null
          ? "Needs a full month, 20 subscriptions and some churn"
          : "After fees and direct costs",
      ],
    ],
    tables: [
      {
        title: "Subscription activity",
        columns: [["Event"], ["Count", "n"]],
        rows: [
          ["New subscriptions", m.new],
          ["Renewals", m.renewals],
          ["Reactivations", m.reactivations],
          ["Upgrades", m.upgrades],
          ["Downgrades", m.downgrades],
          ["Cancellations", m.cancellations],
          ["Expirations", m.expirations],
          ["Refunds", m.refunds],
          ["Billing issues", m.billingIssues],
          ["Trials started", m.trials],
          ["Active trials", m.activeTrials],
        ],
      },
      {
        group: "Plans and regions",
        title: "Plan performance",
        columns: [
          ["Plan"],
          ["Active", "n"],
          ["MRR", "usd"],
          ["Share of MRR", "pct"],
        ],
        rows: m.plans.map((p) => [
          p.plan,
          p.active,
          p.mrr,
          ratio(p.mrr, m.mrr),
        ]),
      },
      {
        group: "Plans and regions",
        title: "Entitlements",
        columns: [["Entitlement"], ["Active subscriptions", "n"]],
        rows: m.entitlements,
      },
      {
        group: "Plans and regions",
        title: "Billing cycles",
        columns: [["Cycle"], ["Active", "n"]],
        rows: m.cycles,
      },
      {
        group: "Plans and regions",
        title: "Countries",
        columns: [["Country"], ["Active", "n"]],
        rows: m.countries,
      },
      {
        group: "Retention and churn",
        title: "Cancellation reasons",
        columns: [["Reason"], ["Count", "n"]],
        rows: m.reasons.map(([r, n]) => [title(r.toLowerCase()), n]),
      },
      {
        group: "Retention and churn",
        title: "Retention by starting month",
        columns: [
          ["Started"],
          ["Subscriptions", "n"],
          ...Array.from({ length: 6 }, (_, i) => ["Month " + i, "pct"]),
        ],
        rows: retained.map((c) => [c.cohort, c.size, ...c.retained]),
      },
      {
        title: "Twelve-month trend",
        columns: [
          ["Month"],
          ["Active", "n"],
          ["New", "n"],
          ["Lost", "n"],
          ["MRR", "usd"],
          ["Churn", "pct"],
          ["Revenue churn", "pct"],
        ],
        rows: newest,
      },
      !product && {
        title: "Product comparison",
        columns: [
          ["Product"],
          ["Active", "n"],
          ["MRR", "usd"],
          ["Churn", "pct"],
          ["Trial conversion", "pct"],
        ],
        rows: byProduct.map(({ name, m: r }) => [
          name,
          r?.active ?? null,
          r?.mrr ?? null,
          r?.churn ?? null,
          r?.trialConversion ?? null,
        ]),
      },
    ],
    forms: [],
    notes: [
      "Based on RevenueCat events observed since " +
        day(m.coverage) +
        ". Earlier subscriptions with no event since then are missing, so totals may be low.",
      !m.covered &&
        "This month began before coverage did. Churn and retention are unavailable.",
      "One customer can hold several subscriptions. Customers are counted separately for each product because identities cannot be matched across products.",
      "MRR uses the USD price of each active paid term before store fees. Trials, family sharing and refunded terms are excluded.",
    ],
  };
}

// RevenueCat's own chart values, drawn as it reports them.
function providerCharts(db, product, month) {
  const projects = sources(db, product).filter(
    (s) => s.provider === "revenuecat",
  );
  return projects.flatMap((source) =>
    Object.entries(details(db, source, month)).flatMap(([kind, row]) => {
      const rows = row.data?.rows;
      if (kind === "overview" || !rows?.length) return [];
      const labels = [...new Set(rows.map((r) => r[0]))].sort();
      // One axis holds one unit, so each measure is its own chart.
      return [...new Set(rows.map((r) => r[1]))].map((name) => {
        const own = rows.filter((r) => r[1] === name);
        const money = own[0][3] === "$",
          rate = own[0][3] === "%";
        return {
          type: "trend",
          half: true,
          title:
            (projects.length > 1 ? source.name : "RevenueCat") + " · " + name,
          note:
            "Calculated by RevenueCat." +
            (own.some((r) => r[4] === "Incomplete")
              ? " The last month is not complete."
              : ""),
          labels,
          series: [
            {
              name,
              values: labels.map((m) => {
                const v = own.find((r) => r[0] === m)?.[2] ?? null;
                return v === null ? null : money ? v * 100 : rate ? v / 100 : v;
              }),
            },
          ],
          unit: money ? "usd" : rate ? "pct" : "n",
        };
      });
    }),
  );
}
// Observed events and RevenueCat's own charts are separate accounts of the same
// subscriptions, so they are shown side by side and never combined.
function subscriptionsView(db, context) {
  const { month, product } = context;
  const view = observedSubscriptions(db, context);
  const provider = ["revenuecat"];
  const { mapped, tables, errors, fresh } = sectionTables(
    db,
    product,
    month,
    provider,
  );
  const group = "RevenueCat reports";
  const status = sourceStatus(db, product, month, provider, context.now);
  const extra = [
    attentionTable(errors),
    ...tables.map((t) => ({ ...t, title: "RevenueCat · " + t.title })),
    mapped.length && historyTable(db, product),
  ].filter(Boolean);
  const own = extra.length || status.length;
  return {
    ...view,
    groups: own ? [...(view.groups ?? ["Overview"]), group] : view.groups,
    fresh: view.fresh ?? fresh,
    visuals: [
      ...(view.visuals ?? []),
      ...(status.length ? [sourceBlock(status, group, "Connection")] : []),
      ...providerCharts(db, product, month).map((v) => ({ ...v, group })),
    ],
    tables: [...view.tables, ...extra.map((t) => ({ ...t, group }))],
    forms: [...view.forms, ...sourceForms(month)],
    notes: [
      ...view.notes,
      mapped.length
        ? "RevenueCat tables are charts calculated by RevenueCat, including history from before the webhook. Snapshot charts such as MRR are measured at the start of each month."
        : "To load earlier history, connect a RevenueCat API key under Integrations with chart and overview read access, then assign the project to this product.",
    ],
  };
}

export const views = {
  "finance-profit": profitView,
  "finance-planning": planningView,
  "finance-records": recordsView,
  "finance-bank": bankView,
  subscriptions: subscriptionsView,
  behavior: behaviorView,
  feedback: feedbackView,
  health: healthView,
  releases: releasesView,
  comparison: comparisonView,
  marketing: marketingView,
  email: emailView,
  contacts: contactsView,
  goals: goalsView,
  "goal-summary": goalSummary,
  briefings: briefingsView,
  publishing: publishingView,
};
export function readView(db, query, now = Date.now(), context = {}) {
  const name = query.get("name"),
    month = query.get("month"),
    product = query.get("product") || "";
  if (
    !Object.hasOwn(views, name) ||
    !validMonth(month) ||
    (product && !db.prepare("SELECT 1 FROM products WHERE id=?").get(product))
  )
    throw Error("Unknown report");
  const view = views[name](db, {
    options: {},
    ...context,
    month,
    product,
    query,
    now,
  });
  return {
    ...view,
    name,
    month,
    product,
    generated: now,
    tables: view.tables.filter(Boolean),
    forms: view.forms.filter(Boolean),
    visuals: (view.visuals ?? []).filter(Boolean),
    alerts: (view.alerts ?? []).filter(Boolean),
    notes: view.notes.filter(Boolean),
  };
}
export const actions = {
  "revenue-basis": saveBasis,
  "finance-plan": (db, v) =>
    savePlan(db, v, v.cash ? parseCents(v.cash, { negative: true }) : null),
  "record-add": addRecord,
  "record-remove": removeRecord,
  "usage-remove": remove_usage,
  "payout-remove": remove_payout,
  "rate-save": saveRate,
  "budget-set": (db, v) =>
    setBudget(db, {
      product: v.scope,
      month: v.month,
      cents: parseCents(v.amount),
    }),
  "bank-resolve": resolveLine,
  ...importActions,
  ...productActions,
  ...marketingActions,
  ...emailActions,
  ...contactActions,
  ...goalActions,
  ...briefingActions,
  ...publishingActions,
};
