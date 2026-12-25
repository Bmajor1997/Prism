import {
  choices,
  day,
  field,
  file,
  nameOf,
  pageOf,
  pageSize,
  productField,
  products,
  title,
} from "./view-kit.js";
import { emailActions, emailView } from "./email-views.js";
import { publishingActions, publishingView } from "./publishing-views.js";
import { goalActions, goalsView, goalSummary } from "./goal-views.js";
import { briefingActions, briefingsView } from "./briefing-views.js";
import { marketingActions, marketingView } from "./marketing-views.js";
import {
  attentionTable,
  behaviorView,
  connectionForms,
  connectionTables,
  feedbackView,
  sectionTables,
  healthView,
  releasesView,
  comparisonView,
  productActions,
} from "./product-views.js";
import { categories, costSummary, setBudget } from "./costs.js";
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
import { forecast, simulate } from "./planning.js";
import {
  addRecord,
  importRecords,
  removeRecord,
  revenueTypes,
  saveRate,
} from "./records.js";
import {
  discrepancies,
  importBank,
  resolveLine,
  suggestions,
  unmatchedPayouts,
} from "./bank.js";
import {
  cohorts,
  latest,
  loadEvents,
  subscriptionMetrics,
} from "./subscription-metrics.js";
import { parseCents, ratio, shiftMonth, validMonth } from "./money.js";

function profitView(db, { month, product }) {
  const p = profitAndLoss(db, month, product);
  const history = profitHistory(db, month, product);
  const before = history.at(-2);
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
  return {
    cards: [
      [
        "Gross revenue",
        p.revenue,
        "usd",
        p.revenue !== null && before.revenue > 0
          ? (((p.revenue - before.revenue) / before.revenue) * 100).toFixed(1) +
            "% vs prior month"
          : "No prior comparison",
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

const simulationDefaults = {
  monthly: "9.99",
  annual: "79.99",
  annualShare: "20",
  subscribers: "",
  added: "",
  churn: "",
  fee: "15",
  variable: "0",
  fixed: "",
  months: "12",
};
function planningView(db, { month, product, query, now }) {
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
  const values = { ...simulationDefaults };
  for (const key of Object.keys(values))
    if (query.has(key)) values[key] = query.get(key).slice(0, 20);
  let sim;
  if (query.has("monthly")) {
    const input = { ...values };
    for (const key of ["monthly", "annual", "variable", "fixed"])
      input[key] = parseCents(values[key]);
    sim = simulate(input);
  }
  const f = (name, label, hint) =>
    field(name, label, "number", {
      value: values[name],
      step: "any",
      min: 0,
      hint,
    });
  return {
    cards: sim
      ? [
          [
            "Contribution per subscriber",
            sim.contribution,
            "usd",
            "Monthly, after fees and variable cost",
          ],
          ["Break-even subscribers", sim.breakEven, "n", "At these prices"],
          [
            "Monthly plan over a year",
            sim.monthlyYear,
            "usd",
            "Per subscriber, after expected churn",
          ],
          [
            "Annual plan",
            sim.annualYear,
            "usd",
            sim.discount === null
              ? ""
              : (sim.discount * 100).toFixed(0) +
                "% below twelve monthly payments",
          ],
        ]
      : [],
    tables: [
      sim && {
        title: "Simulated scenarios",
        columns: [
          ["Scenario"],
          ["Ending subscribers", "n"],
          ["Ending MRR", "usd"],
          ["Ending monthly profit", "usd"],
          ["Total profit", "usd"],
          ["First profitable month", "n"],
        ],
        rows: sim.rows.map((r) => [
          r.name,
          r.subscribers,
          r.mrr,
          r.profit,
          r.total,
          r.profitable,
        ]),
      },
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
        view: "finance-planning",
        title: "Simulate pricing and growth",
        submit: "Run simulation",
        fields: [
          f("monthly", "Monthly price (USD)"),
          f("annual", "Annual price (USD)"),
          f("annualShare", "Subscribers on annual (%)"),
          f("subscribers", "Current subscribers"),
          f("added", "New subscribers per month"),
          f("churn", "Monthly churn (%)"),
          f("fee", "Store and payment fees (%)"),
          f("variable", "Variable cost per subscriber (USD)"),
          f("fixed", "Fixed monthly costs (USD)"),
          f("months", "Months to simulate"),
        ],
      },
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
      "Simulations use only the values you enter. Worst case lowers new subscribers by 30% and raises churn by 30%. Best case does the opposite.",
    ],
  };
}

function recordsView(db, { month, product, query, now }) {
  const p = profitAndLoss(db, month, product);
  const costs = costSummary(db, month, product);
  const total = db
    .prepare(
      "SELECT count(*) n FROM entries WHERE date LIKE ? AND (?='' OR product=?)",
    )
    .get(month + "%", product, product).n;
  const page = pageOf(query, "records", total);
  const recent = db
    .prepare(
      `SELECT e.*,d.category,d.description,d.original_currency,d.original_cents,d.rate_source FROM entries e LEFT JOIN entry_details d ON d.entry=e.id
 WHERE e.date LIKE ? AND (?='' OR e.product=?) ORDER BY e.date DESC,e.id LIMIT ${pageSize} OFFSET ?`,
    )
    .all(month + "%", product, product, page.offset);
  const recurring = new Set(
    db
      .prepare("SELECT entry FROM recurring_posts")
      .all()
      .map((r) => r.entry),
  );
  const campaigns = db
    .prepare("SELECT id,name FROM campaigns WHERE product=?")
    .all(product);
  const types = [
    ...revenueTypes.map((c) => ["revenue:" + c, "Revenue · " + title(c)]),
    ...categories.map((c) => ["expense:" + c, "Expense · " + title(c)]),
  ];
  const today = day(now);
  return {
    cards: [],
    tables: [
      {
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
        title: "Records this month" + page.label,
        open: true,
        columns: [
          ["Date"],
          ["Product"],
          ["Type"],
          ["Category"],
          ["Description"],
          ["Amount", "usd"],
          ["Original"],
          ["Rate source"],
        ],
        rows: recent.map((r) => [
          r.date,
          nameOf(db, r.product),
          title(r.kind),
          r.category ? title(r.category) : "Not classified",
          r.description ?? "",
          r.cents,
          r.original_currency
            ? r.original_currency + " " + (r.original_cents / 100).toFixed(2)
            : "USD",
          r.rate_source ?? "",
        ]),
      },
    ],
    forms: [
      page.form("finance-records", "Show other records"),
      {
        action: "record-add",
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
        title: "Import revenue or expenses",
        submit: "Import records",
        fields: [productField(db, product), file("CSV file")],
        note: "Columns: date, type (revenue or expense), amount, category. Optional: currency, description, reference.",
      },
      {
        action: "budget-set",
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
      recent.some((r) => !recurring.has(r.id)) && {
        action: "record-remove",
        title: "Remove a record",
        submit: "Remove record",
        fields: [
          field("id", "Record", "select", {
            options: recent
              .filter((r) => !recurring.has(r.id))
              .map((r) => [
                r.id,
                `${r.date} · ${nameOf(db, r.product)} · ${title(r.kind)} · $${(r.cents / 100).toFixed(2)} ${r.description ?? ""}`,
              ]),
          }),
          field("confirm", "Permanently remove this record", "checkbox", {
            value: "remove",
          }),
        ],
      },
    ].filter(Boolean),
    notes: [
      "Totals are USD. Other currencies keep their original amount and are converted with your saved rate from the 35 days before the record.",
      "Importing the same file again adds nothing. Records without a reference are matched by their full content.",
    ],
  };
}

function bankView(db, { month, product, query, now }) {
  const all = db
    .prepare(
      `SELECT count(*) lines,COALESCE(sum(state='open'),0) unresolved,
 sum(CASE WHEN currency='USD' AND cents>0 THEN cents END) received FROM bank_lines WHERE date LIKE ?`,
    )
    .get(month + "%");
  // Unresolved lines come first because they are the ones that need a decision.
  const page = pageOf(query, "lines", all.lines);
  const lines = db
    .prepare(
      `SELECT * FROM bank_lines WHERE date LIKE ? ORDER BY state<>'open',date DESC,id LIMIT ${pageSize} OFFSET ?`,
    )
    .all(month + "%", page.offset);
  const payouts = unmatchedPayouts(db);
  const open = lines.filter((l) => l.state === "open");
  const issues = discrepancies(db, month, product, now);
  const label = (l) =>
    `${l.date} · ${l.description} · ${l.currency} ${(l.cents / 100).toFixed(2)}`;
  const matches = open.flatMap((l) =>
    suggestions(db, l, payouts).map((p) => [l, p]),
  );
  const outgoing = open.filter((l) => l.cents < 0);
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
        "Discrepancies",
        issues.length,
        "n",
        "Payouts, statements and bank lines",
      ],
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
        title: "Bank transactions" + page.label,
        columns: [
          ["Date"],
          ["Account"],
          ["Description"],
          ["Amount", "money"],
          ["Status"],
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
        ]),
      },
    ],
    forms: [
      page.form("finance-bank", "Show other bank transactions"),
      {
        action: "bank-import",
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
        note: "Columns: date, description, amount. Money out must be negative.",
      },
      ...matches.slice(0, 10).map(([l, p]) => ({
        action: "bank-resolve",
        title: "Match " + label(l),
        submit: "Confirm match",
        fields: [
          { name: "id", type: "hidden", value: l.id },
          {
            name: "resolution",
            type: "hidden",
            value: "payout:" + p.product + ":" + p.reference,
          },
        ],
        note:
          "Same amount as payout " +
          p.reference +
          " for " +
          nameOf(db, p.product) +
          " on " +
          p.date +
          ".",
      })),
      outgoing.length && {
        action: "bank-resolve",
        title: "Record bank expense",
        submit: "Record expense",
        fields: [
          field("id", "Transaction", "select", {
            options: outgoing.map((l) => [l.id, label(l)]),
          }),
          { name: "resolution", type: "hidden", value: "expense" },
          productField(db, product),
          field("category", "Category", "select", {
            options: choices(categories),
          }),
        ],
        note: "Skip transactions already recorded as an expense or invoice.",
      },
      open.length && {
        action: "bank-resolve",
        title: "Ignore a transaction",
        submit: "Ignore transaction",
        fields: [
          field("id", "Transaction", "select", {
            options: open.map((l) => [l.id, label(l)]),
          }),
          { name: "resolution", type: "hidden", value: "ignore" },
        ],
      },
      lines.some((l) => ["payout", "ignored"].includes(l.state)) && {
        action: "bank-resolve",
        title: "Undo a match",
        submit: "Reopen transaction",
        fields: [
          field("id", "Transaction", "select", {
            options: lines
              .filter((l) => ["payout", "ignored"].includes(l.state))
              .map((l) => [l.id, label(l)]),
          }),
          { name: "resolution", type: "hidden", value: "reopen" },
        ],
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
  const trend = Array.from({ length: 12 }, (_, i) => shiftMonth(month, -i)).map(
    (period) => {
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
    },
  );
  const versus = (key) =>
    before
      ? "Prior month " + (before[key] ?? "unavailable").toLocaleString("en-US")
      : "No prior month";
  return {
    fresh: latest(events),
    cards: [
      ["Active subscriptions", m.active, "n", versus("active")],
      [
        "Paying customers",
        m.customers,
        "n",
        "Distinct customers with an active subscription",
      ],
      ["MRR", m.mrr, "usd", "Longer plans spread per month"],
      ["ARR", m.arr, "usd", "Twelve times MRR"],
      [
        "Subscriber churn",
        m.churn,
        "pct",
        m.covered
          ? m.lost + " of " + m.openingActive + " lost"
          : "History starts inside this month",
      ],
      ["Revenue churn", m.revenueChurn, "pct", "Lost and downgraded MRR"],
      ["Retention", m.retention, "pct", "Of subscriptions active at the start"],
      [
        "Trial conversion",
        m.trialConversion,
        "pct",
        m.maturedTrials + " trials started this month have ended",
      ],
      [
        "Revenue per customer",
        m.revenuePerCustomer,
        "usd",
        "Paid this month, before fees",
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
        title: "Entitlements",
        columns: [["Entitlement"], ["Active subscriptions", "n"]],
        rows: m.entitlements,
      },
      {
        title: "Billing cycles",
        columns: [["Cycle"], ["Active", "n"]],
        rows: m.cycles,
      },
      {
        title: "Countries",
        columns: [["Country"], ["Active", "n"]],
        rows: m.countries,
      },
      {
        title: "Cancellation reasons",
        columns: [["Reason"], ["Count", "n"]],
        rows: m.reasons.map(([r, n]) => [title(r.toLowerCase()), n]),
      },
      {
        title: "Retention by starting month",
        columns: [
          ["Started"],
          ["Subscriptions", "n"],
          ...Array.from({ length: 6 }, (_, i) => ["Month " + i, "pct"]),
        ],
        rows: cohorts(events, month, now).map((c) => [
          c.cohort,
          c.size,
          ...c.retained,
        ]),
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
        rows: trend,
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
        rows: products(db).map((p) => {
          const r = subscriptionMetrics(
            events.filter((e) => e.product === p.id),
            month,
            now,
          );
          return [
            p.name,
            r?.active ?? null,
            r?.mrr ?? null,
            r?.churn ?? null,
            r?.trialConversion ?? null,
          ];
        }),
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
  return {
    ...view,
    fresh: view.fresh ?? fresh,
    tables: [
      ...view.tables,
      attentionTable(errors),
      ...tables.map((t) => ({ ...t, title: "RevenueCat · " + t.title })),
      ...(mapped.length ? connectionTables(db, product) : []),
    ],
    forms: [...view.forms, ...connectionForms(db, product, month, provider)],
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
  "records-import": importRecords,
  "record-remove": removeRecord,
  "rate-save": saveRate,
  "budget-set": (db, v) =>
    setBudget(db, {
      product: v.scope,
      month: v.month,
      cents: parseCents(v.amount),
    }),
  "bank-import": (db, v) => importBank(db, v),
  "bank-resolve": resolveLine,
  ...productActions,
  ...marketingActions,
  ...emailActions,
  ...goalActions,
  ...briefingActions,
  ...publishingActions,
};
