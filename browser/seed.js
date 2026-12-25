import { suppress } from "../email.js";
// Test-only business. Every value is synthetic, no provider is contacted, and
// the server never imports this file. Votic has rich provider data, Relish has
// manual records and Spectra has almost nothing, so gaps are visible too.
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../database.js";
import { addLink, campaignFromTemplate, importAds } from "../attribution.js";
import { importBank } from "../bank.js";
import { generateBriefing, saveSchedule } from "../briefings.js";
import { setBudget } from "../costs.js";
import { payout } from "../finance.js";
import { archiveGoal, checkIn, recordGoals, saveGoal } from "../goals.js";
import { shiftMonth, transaction } from "../money.js";
import { saveBasis, savePlan } from "../profit.js";
import { saveEventMap } from "../provider-details.js";
import { importRecords } from "../records.js";
import { recordEvent } from "../revenuecat.js";

const day = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
// A fixed sequence, so every run draws the same workspace.
function sequence(seed) {
  let n = seed;
  return () => (n = (n * 48271) % 2147483647) / 2147483647;
}

function finance(db, now, month) {
  const random = sequence(7);
  const costs = {
    relish: [
      ["hosting", 420],
      ["marketing", 610],
      ["software", 240],
      ["ai", 130],
      ["payment_fees", 210],
    ],
    votic: [
      ["hosting", 380],
      ["marketing", 540],
      ["ai", 260],
      ["software", 120],
    ],
  };
  for (const [product, list] of Object.entries(costs)) {
    const rows = [];
    for (let back = 13; back >= 0; back--) {
      const m = shiftMonth(month, -back),
        growth = 1 + (13 - back) * 0.05;
      const add = (d, ...row) => {
        const date = m + "-" + String(d).padStart(2, "0");
        if (date <= iso(now)) rows.push([date, ...row].join(","));
      };
      if (product === "relish")
        for (let d = 2; d < 28; d += 5)
          add(
            d,
            "revenue",
            (
              Math.round(52000 * growth * (0.85 + random() * 0.3)) / 100
            ).toFixed(2),
            d % 2 ? "subscription" : "one_time",
            "Store sales",
          );
      list.forEach(([category, dollars], i) =>
        add(
          3 + i * 2,
          "expense",
          (dollars * growth * (0.9 + random() * 0.2)).toFixed(2),
          category,
          category + " invoice",
        ),
      );
      if (product === "relish")
        add(15, "expense", "45.00", "refunds", "Customer refund");
    }
    importRecords(db, {
      product,
      csv: "date,type,amount,category,description\n" + rows.join("\n"),
    });
  }
  saveBasis(db, { product: "votic", basis: "provider" });
  savePlan(db, { tax: "25" }, 1840000);
  setBudget(db, { product: "relish", month, cents: 200000 });
  setBudget(db, { product: "votic", month, cents: 110000 });
  const last = shiftMonth(month, -1);
  payout(db, {
    product: "votic",
    reference: "PAY-1042",
    cents: 214050,
    fees: 37800,
    date: last + "-12",
  });
  payout(db, {
    product: "relish",
    reference: "STR-778",
    cents: 301000,
    fees: 9640,
    date: last + "-20",
  });
  // One payout has a matching deposit and one is still on its way.
  if (month + "-12" <= iso(now)) {
    payout(db, {
      product: "votic",
      reference: "PAY-1043",
      cents: 214050,
      fees: 37800,
      date: month + "-11",
    });
    payout(db, {
      product: "relish",
      reference: "STR-779",
      cents: 287500,
      fees: 9120,
      date: month + "-12",
    });
  }
  for (const m of [last, month]) {
    const lines = [
      ["12", "App store payout", "2140.50"],
      ["15", "Cloud hosting", "-402.11"],
      ["21", "Card processor deposit", "2998.00"],
      ["23", "Office rent", "-650.00"],
    ].filter(([d]) => m + "-" + d <= iso(now));
    if (lines.length)
      importBank(db, {
        account: "Main checking",
        currency: "USD",
        csv:
          "date,description,amount\n" +
          lines.map(([d, ...r]) => [m + "-" + d, ...r].join(",")).join("\n"),
      });
  }
}

function subscriptions(db, now, month) {
  const random = sequence(42);
  const first = Date.parse(shiftMonth(month, -13) + "-01");
  const event = (type, id, at, extra) =>
    recordEvent(db, "votic", {
      id,
      type,
      environment: "PRODUCTION",
      app_id: "app",
      store: extra.annual ? "PLAY_STORE" : "APP_STORE",
      product_id: extra.annual ? "pro_annual" : "pro_monthly",
      original_transaction_id: extra.who,
      transaction_id: extra.who + ":" + (extra.turn ?? 0),
      app_user_id: "user-" + extra.who,
      price: extra.price ?? (extra.annual ? 79.99 : 9.99),
      purchased_at_ms: extra.from ?? at,
      expiration_at_ms: extra.to,
      event_timestamp_ms: at,
      country_code: ["US", "GB", "DE", "CA"][extra.n % 4],
      commission_percentage: 0.15,
      tax_percentage: 0.07,
      entitlement_ids: ["pro"],
      ...extra.also,
    });
  transaction(db, () => {
    for (let n = 0; n < 420; n++) {
      const at = Math.floor(first + (now - first) * Math.sqrt(random())),
        who = "s" + n,
        annual = random() < 0.22,
        trial = random() < 0.35;
      const length = (annual ? 365 : 30) * day;
      let from = at;
      if (trial) {
        event("INITIAL_PURCHASE", who + "t", at, {
          who,
          n,
          annual,
          price: 0,
          to: at + 7 * day,
          also: { period_type: "TRIAL" },
        });
        from = at + 7 * day;
        if (random() < 0.38 || from > now) {
          if (from <= now)
            event("EXPIRATION", who + "te", from, { who, n, annual, to: from });
          continue;
        }
      }
      for (let turn = trial ? 1 : 0; from <= now; turn++, from += length) {
        event(turn ? "RENEWAL" : "INITIAL_PURCHASE", who + "p" + turn, from, {
          who,
          n,
          annual,
          turn,
          to: from + length,
        });
        if (random() < 0.09) {
          const end = from + length;
          event("CANCELLATION", who + "c", Math.min(from + 5 * day, now), {
            who,
            n,
            annual,
            turn,
            from,
            to: end,
            also: {
              cancel_reason: ["UNSUBSCRIBE", "BILLING_ERROR", "PRICE_INCREASE"][
                n % 3
              ],
            },
          });
          if (end <= now)
            event("EXPIRATION", who + "e", end, {
              who,
              n,
              annual,
              turn,
              from,
              to: end,
            });
          break;
        }
      }
    }
  });
}

function connect(db, now, provider, scope, resource, name, error = null) {
  const id = provider + "-" + scope;
  db.prepare(
    "INSERT INTO provider_accounts(id,provider,label,credential,minutes,due,last_attempt,last_success,error) VALUES(?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    provider,
    name + " account",
    "synthetic",
    1440,
    now + 300 * day,
    now - 3600000,
    now - 3600000,
    error,
  );
  db.prepare("INSERT INTO provider_resources VALUES(?,?,?,?,1)").run(
    id,
    resource,
    name,
    "Synthetic",
  );
  db.prepare("INSERT INTO provider_mappings VALUES(?,?,?)").run(
    id,
    scope,
    resource,
  );
  return (kind, month, rows, extra = {}) =>
    db
      .prepare("INSERT INTO provider_details VALUES(?,?,?,?,?,?,?,?,?)")
      .run(
        id,
        scope,
        resource,
        kind,
        month,
        extra.synced ?? now - 7200000,
        extra.synced ?? now - 7200000,
        extra.error ?? null,
        JSON.stringify({ rows, partial: false, ...extra.data }),
      );
}
function analytics(db, now, month) {
  const random = sequence(99);
  saveEventMap(db, {
    product: "votic",
    funnel:
      "Opened the app = app_opened\nCreated an account = signed_up\nRecorded a note = note_created\nSubscribed = subscribed",
    features:
      "Voice notes = voice_note\nShared folders = folder_shared\nExport = export_pdf\nWidgets = widget_added",
  });
  const save = connect(db, now, "posthog", "votic", "1", "Votic app");
  const steps = ["app_opened", "signed_up", "note_created", "subscribed"];
  for (let back = 11; back >= 0; back--) {
    const m = shiftMonth(month, -back),
      people = Math.round(3200 * (1 + (11 - back) * 0.07));
    const synced = back ? Date.parse(shiftMonth(m, 1) + "-05") : undefined;
    save(
      "usage",
      m,
      [
        [
          "Month",
          people,
          Math.round(people * 0.34),
          Math.round(people * 0.46),
          Math.round(people * 0.17),
          Math.round(people * 3.4),
          people * 21,
        ],
      ],
      { synced },
    );
    if (back > 1) continue;
    const days = [];
    for (
      let d = Date.parse(m + "-01");
      iso(d).startsWith(m) && d < now;
      d += day
    )
      days.push([
        iso(d),
        Math.round(people * (0.14 + random() * 0.06)),
        Math.round(people * (0.19 + random() * 0.07)),
        Math.round(people * 0.9),
      ]);
    save("daily", m, days, { synced });
    save("sessions", m, [["Month", people * 3, 214, 96]], { synced });
    save(
      "events",
      m,
      [
        ["app_opened", people * 8, people],
        ["note_created", people * 3, Math.round(people * 0.41)],
        ["voice_note", people, Math.round(people * 0.33)],
        ["signed_up", Math.round(people * 0.6), Math.round(people * 0.58)],
        ["export_pdf", 610, 288],
        ["folder_shared", 940, 402],
        ["subscribed", 260, 254],
      ],
      { synced },
    );
    save(
      "funnel",
      m,
      [
        [1, Math.round(people * 0.42), 0],
        [2, Math.round(people * 0.17), 0],
        [3, Math.round(people * 0.34), 0],
        [4, Math.round(people * 0.07), 5400],
      ],
      { synced, data: { steps } },
    );
    const cohorts = [];
    for (let c = 0; c < 6; c++) {
      const size = 420 + c * 35;
      for (let later = 0; later < 6 - c; later++)
        cohorts.push([
          shiftMonth(m, c - 5) + "-01",
          later,
          Math.round(size * [1, 0.52, 0.41, 0.35, 0.31, 0.29][later]),
        ]);
    }
    save("monthly_retention", m, cohorts, { synced });
    save(
      "acquisition",
      m,
      [
        ["google", "organic", "Not provided", "google.com", 1180, 96],
        ["newsletter", "email", "spring-launch", "Not provided", 420, 51],
        ["tiktok", "cpc", "spring-launch", "tiktok.com", 690, 38],
        ["youtube", "social", "creator-series", "youtube.com", 350, 22],
        [
          "Not provided",
          "Not provided",
          "Not provided",
          "Not provided",
          760,
          47,
        ],
      ],
      { synced, data: { goal: "subscribed" } },
    );
    save(
      "places",
      m,
      [
        ["US", "Mobile", 1510],
        ["GB", "Mobile", 720],
        ["DE", "Desktop", 510],
        ["US", "Desktop", 640],
        ["CA", "Mobile", 330],
        ["FR", "Tablet", 120],
      ],
      { synced },
    );
    save(
      "errors",
      m,
      [
        ["TypeError", "3.2.0", 41, 29],
        ["NetworkError", "3.1.4", 18, 15],
      ],
      { synced },
    );
  }
  db.prepare("INSERT INTO detail_schedules VALUES(?,?,?,?,?,?)").run(
    "posthog-votic",
    "votic",
    "1",
    7,
    now + 4 * day,
    now + 18 * day,
  );
  for (const [i, saved, failed, note] of [
    [1, 9, 0, null],
    [8, 7, 2, null],
    [15, 0, 0, "Stopped after 24 hours without access"],
  ])
    db.prepare(
      "INSERT INTO detail_jobs(id,account,scope,resource,month,pending,created,finished,saved,failed,note) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "job" + i,
      "posthog-votic",
      "votic",
      "1",
      month,
      "[]",
      now - i * day,
      now - i * day + 60000,
      saved,
      failed,
      note,
    );
  const web = connect(
    db,
    now,
    "googleAnalytics",
    "relish",
    "properties/2",
    "Relish website",
  );
  web("usage", month, [["Month", 5210, 3110, 1440, 260, 7420, 88, 0.61]]);
  web("devices", month, [
    ["mobile", 3610, 5020],
    ["desktop", 1380, 2100],
    ["tablet", 220, 300],
  ]);
  web("countries", month, [
    ["United States", 2810, 4020],
    ["United Kingdom", 940, 1310],
    ["Canada", 610, 890],
    ["Australia", 400, 520],
  ]);
  web("channels", month, [
    ["Organic Search", 2210, 3110, 2040, 180],
    ["Direct", 1290, 1800, 1010, 95],
    ["Organic Social", 910, 1290, 610, 42],
    ["Email", 480, 720, 510, 77],
  ]);
  web("landing", month, [
    ["/", 2410, 3200, 120],
    ["/recipes", 1610, 2100, 96],
    ["/pricing", 610, 880, 140],
  ]);
  web("daily", month, [], { error: "Provider unavailable" });
}

function marketing(db, now, month) {
  for (const [product, name] of [
    ["votic", "Spring launch"],
    ["votic", "Creator series"],
    ["relish", "Recipe week"],
  ])
    campaignFromTemplate(db, { product, template: "launch", name });
  db.exec(
    "UPDATE campaigns SET status='active',budget=90000 WHERE name<>'Creator series'",
  );
  const id = (name) =>
    db.prepare("SELECT id FROM campaigns WHERE name=?").get(name).id;
  for (const [campaign, source, medium] of [
    ["Spring launch", "newsletter", "email"],
    ["Spring launch", "tiktok", "cpc"],
    ["Creator series", "youtube", "social"],
  ])
    addLink(db, {
      product: "votic",
      campaign: id(campaign),
      destination: "https://votic.example/start",
      source,
      medium,
    });
  const rows = [];
  for (let back = 5; back >= 0; back--)
    for (const [campaign, dollars] of [
      ["spring-launch", 160],
      ["creator-series", 70],
    ])
      for (const d of ["04", "18"]) {
        const date = shiftMonth(month, -back) + "-" + d;
        if (date <= iso(now))
          rows.push(
            [
              date,
              campaign,
              dollars + (5 - back) * 12,
              dollars * 90,
              dollars * 2,
              Math.round(dollars / 9),
            ].join(","),
          );
      }
  importAds(db, {
    product: "votic",
    channel: "tiktok",
    csv:
      "date,campaign,spend,impressions,clicks,conversions\n" + rows.join("\n"),
  });
  const add = db.prepare(
    "INSERT INTO marketing_content(id,product,campaign,title,body,platform,status,scheduled,updated) VALUES(?,?,?,?,?,?,?,?,?)",
  );
  [
    ["Voice notes in 30 seconds", "youtube", "approved"],
    ["Three folders, one team", "instagram", "scheduled"],
    ["Meet the new widgets", "tiktok", "scheduled"],
    ["Behind the recording", "youtube", "scheduled"],
    ["Studio tour", "tiktok", "draft"],
    ["How sharing works", "instagram", "scheduled"],
    ["A quieter inbox", "instagram", "approved"],
    ["Search that listens", "youtube", "approved"],
    ["Notes on the train", "tiktok", "review"],
  ].forEach(([title, platform, status], i) =>
    add.run(
      "content" + i,
      "votic",
      id("Spring launch"),
      title,
      title + ". See how it works in the app.",
      platform,
      status,
      status === "scheduled"
        ? new Date(now + (i - 2) * 2 * day).toISOString()
        : null,
      new Date(now - i * day).toISOString(),
    ),
  );
  const account = db.prepare(
    "INSERT INTO social_accounts(id,product,platform,external,name,credential,error,created) VALUES(?,?,?,?,?,?,?,?)",
  );
  account.run(
    "yt",
    "votic",
    "youtube",
    "c1",
    "Votic",
    "synthetic",
    null,
    iso(now - 40 * day),
  );
  account.run(
    "ig",
    "votic",
    "instagram",
    "c2",
    "votic.app",
    "synthetic",
    null,
    iso(now - 30 * day),
  );
  account.run(
    "tt",
    "votic",
    "tiktok",
    "c3",
    "@votic",
    "synthetic",
    "Access expired. Reconnect this account",
    iso(now - 20 * day),
  );
  const publication = db.prepare(
    "INSERT INTO publications(id,product,account,content,title,caption,settings,file,bytes,hash,status,due,attempts,external,url,note,created,finished) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  [
    ["yt", 0, "published", -5, "https://youtu.be/synthetic", null, "public"],
    ["ig", 1, "scheduled", 3, null, null, "public"],
    [
      "tt",
      2,
      "failed",
      -1,
      null,
      "Access expired. Reconnect this account",
      "SELF_ONLY",
    ],
    ["yt", 3, "uploading", 0, null, null, "unlisted"],
    ["ig", 5, "processing", 0, null, null, "public"],
    [
      "tt",
      4,
      "unknown",
      -8,
      null,
      "The platform did not confirm the result",
      "SELF_ONLY",
    ],
    ["yt", 0, "cancelled", -9, null, "Cancelled by you", "private"],
  ].forEach(([to, content, status, days, url, note, privacy], i) =>
    publication.run(
      "pub" + i,
      "votic",
      to,
      "content" + content,
      db
        .prepare("SELECT title FROM marketing_content WHERE id=?")
        .get("content" + content).title,
      "Caption",
      JSON.stringify({ privacy }),
      "file" + i,
      18400000 + i * 900000,
      "hash",
      status,
      now + (days || 200) * day,
      1,
      null,
      url,
      note,
      now - 10 * day + i,
      ["published", "failed", "unknown", "cancelled"].includes(status)
        ? now + days * day
        : null,
    ),
  );
}

function email(db, now) {
  const random = sequence(5);
  const contact = db.prepare(
    "INSERT INTO audience_contacts VALUES(?,?,?,?,?,?,?)",
  );
  const consent = db.prepare("INSERT INTO consent_events VALUES(?,?,?,?,?)");
  transaction(db, () => {
    for (let n = 0; n < 260; n++) {
      const status =
        n % 13 === 0 ? "unsubscribed" : n % 9 === 0 ? "pending" : "subscribed";
      const created = new Date(now - (n % 120) * day).toISOString();
      contact.run(
        "contact" + n,
        "votic",
        `person${n}@example.com`,
        n % 4 ? "Person " + n : "",
        ["beta", "newsletter", "beta,newsletter", ""][n % 4],
        status,
        created,
      );
      if (status !== "pending")
        consent.run(
          "consent" + n,
          "contact" + n,
          status,
          "Website signup form",
          created,
        );
    }
  });
  db.prepare("INSERT INTO email_templates VALUES(?,?,?,?,?,?)").run(
    "template",
    "votic",
    "Release note",
    "What is new in Votic",
    "Hello {{name}},\n\nVoice notes now work offline.\n\nRead more at https://votic.example/new",
    iso(now),
  );
  const add = db.prepare(
    "INSERT INTO emails(id,product,kind,name,subject,body,segment,days,status,approved,starts,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const text =
    "Hello {{name}},\n\nVoice notes now work offline.\n\nRead more at https://votic.example/new";
  [
    [
      "e1",
      "campaign",
      "Offline release",
      "Voice notes now work offline",
      "newsletter",
      0,
      "finished",
    ],
    [
      "e2",
      "campaign",
      "Summer update",
      "Three things we improved",
      "",
      0,
      "draft",
    ],
    ["w1", "welcome", "Welcome", "Welcome to Votic", "", 0, "approved"],
    [
      "w2",
      "welcome",
      "First note",
      "Record your first note",
      "",
      3,
      "approved",
    ],
    [
      "w3",
      "welcome",
      "Invite a friend",
      "Votic is better together",
      "",
      10,
      "draft",
    ],
    [
      "r1",
      "reengage",
      "We miss you",
      "Your notes are waiting",
      "",
      60,
      "stopped",
    ],
  ].forEach(([id, kind, name, subject, segment, days, status], i) =>
    add.run(
      id,
      "votic",
      kind,
      name,
      subject,
      text,
      segment,
      days,
      status,
      status === "draft" ? null : now - 20 * day,
      status === "draft" ? null : now - 20 * day,
      new Date(now - (30 - i) * day).toISOString(),
    ),
  );
  const deliver = db.prepare(
    "INSERT INTO email_deliveries(id,email,contact,status,due,attempts,first_attempt,attempt,provider,sent,opened,clicked,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  transaction(db, () => {
    for (let n = 1; n < 170; n++) {
      const r = random();
      const status =
        r < 0.9
          ? "delivered"
          : r < 0.94
            ? "bounced"
            : r < 0.95
              ? "complained"
              : r < 0.97
                ? "failed"
                : r < 0.98
                  ? "unknown"
                  : "queued";
      const sent = ["failed", "unknown", "queued"].includes(status)
        ? null
        : now - 19 * day;
      deliver.run(
        "d" + n,
        n % 5 ? "e1" : "w1",
        "contact" + n,
        status,
        now - 19 * day,
        1,
        now - 19 * day,
        now - 19 * day,
        "p" + n,
        sent,
        sent && r < 0.45 ? now - 18 * day : null,
        sent && r < 0.14 ? now - 18 * day : null,
        {
          bounced: "Mailbox not found",
          complained: "Marked as spam",
          failed: "Refused by the provider",
          unknown: "No confirmation received",
        }[status] ?? null,
      );
    }
  });
  // The provider's reports also stop later email to these people.
  for (const r of db
    .prepare(
      "SELECT c.*,d.status final FROM audience_contacts c JOIN email_deliveries d ON d.contact=c.id WHERE d.status IN ('bounced','complained')",
    )
    .all()) {
    suppress(db, r.product, r.email, r.final);
    db.prepare(
      "UPDATE audience_contacts SET status='unsubscribed' WHERE id=?",
    ).run(r.id);
  }
}

function product(db, now) {
  const add = db.prepare("INSERT INTO feedback VALUES(?,?,?,?,?,?,?,?,?,?)");
  const detail = db.prepare("INSERT INTO feedback_details VALUES(?,?,?)");
  const texts = [
    [
      "Sync is slow",
      "The sync is slow on hotel networks and drops recordings.",
    ],
    ["Love voice notes", "Voice notes are excellent. Offline mode please."],
    [
      "Export fails",
      "Export fails when the note has photos. Offline mode would help.",
    ],
    ["Great app", "Simple and quick."],
    ["Crash on start", "Crash on start after the last update."],
  ];
  for (let n = 0; n < 48; n++) {
    const [title, body] = texts[n % 5];
    const at = new Date(now - n * 2.4 * day).toISOString();
    const review = n % 3 !== 0;
    add.run(
      "f" + n,
      n % 6 ? "votic" : "relish",
      review ? "review" : n % 2 ? "bug" : "feature",
      title,
      body,
      n % 15 ? "normal" : "high",
      n % 4 ? "open" : "resolved",
      review ? "App Store" : "Email",
      at,
      at,
    );
    if (review)
      detail.run(
        "f" + n,
        [2, 5, 3, 5, 1, 4][n % 6],
        n < 20 ? "3.2.0" : "3.1.4",
      );
  }
  const release = db.prepare(
    "INSERT INTO development_events VALUES(?,?,?,?,?)",
  );
  ["3.2.0", "3.1.4", "3.1.0", "3.0.0"].forEach((v, i) =>
    release.run(
      "votic",
      "r" + i,
      "Votic " + v,
      "https://github.com/example/votic/releases/" + v,
      new Date(now - (6 + i * 34) * day).toISOString(),
    ),
  );
  db.prepare(
    "INSERT INTO integrations(product,repository,last_sync) VALUES(?,?,?)",
  ).run("votic", "example/votic", new Date(now).toISOString());
  db.prepare("INSERT INTO development_snapshots VALUES(?,?,?,?)").run(
    "votic",
    "example/votic",
    new Date(now - 3600000).toISOString(),
    JSON.stringify({
      repository: "example/votic",
      health: "healthy",
      pulls: [
        { title: "Faster sync", draft: false },
        { title: "Tablet layout", draft: true },
      ],
      issues: [
        {
          title: "Recording lost on call",
          labels: ["critical"],
          updated: iso(now - 2 * day),
          url: "https://github.com/example/votic/issues/8",
        },
        {
          title: "Wrong date format",
          labels: ["bug"],
          updated: iso(now - 4 * day),
          url: "https://github.com/example/votic/issues/7",
        },
      ],
      workflows: [
        {
          title: "Build",
          branch: "main",
          status: "completed",
          conclusion: "success",
          url: "https://github.com/example/votic/actions/1",
        },
      ],
    }),
  );
}

function plans(db, now, month) {
  const year = month.slice(0, 4),
    start = shiftMonth(month, -2) + "-01";
  const goal = (v, at = Date.parse(start)) =>
    saveGoal(
      db,
      {
        product: "",
        cadence: "once",
        starts: start,
        ends: shiftMonth(month, 3) + "-28",
        ...v,
      },
      {},
      at,
    );
  goal({
    name: "Revenue this half",
    metric: "monthly_revenue",
    target: "42000",
  });
  goal({
    name: "Grow recurring revenue",
    metric: "mrr",
    target: "3500",
    product: "votic",
  });
  goal({
    name: "Keep monthly costs down",
    metric: "operating_expenses",
    target: "5000",
    cadence: "monthly",
  });
  goal({
    name: "Hold churn under 6%",
    metric: "churn",
    target: "6",
    product: "votic",
    cadence: "quarterly",
    starts: year + "-01-01",
  });
  goal({
    name: "Store reviews",
    metric: "custom",
    unit: "n",
    lower: "no",
    target: "40",
    product: "relish",
    ends: iso(now + 20 * day),
  });
  goal({
    name: "Spectra launch revenue",
    metric: "monthly_revenue",
    target: "2000",
    product: "spectra",
  });
  goal({
    name: "Next quarter profit",
    metric: "net_profit",
    target: "9000",
    starts: shiftMonth(month, 1) + "-01",
    ends: shiftMonth(month, 3) + "-28",
  });
  goal({
    metric: "operating_expenses",
    name: "Earlier cost limit",
    target: "4000",
    cadence: "monthly",
  });
  archiveGoal(
    db,
    db
      .prepare("SELECT id AS goal FROM goals WHERE name='Earlier cost limit'")
      .get(),
    {},
    now,
  );
  const reviews = db
    .prepare("SELECT id FROM goals WHERE name='Store reviews'")
    .get().id;
  [12, 19, 31, 43].forEach((value, i) =>
    checkIn(
      db,
      {
        goal: reviews,
        date: iso(now - (40 - i * 12) * day),
        value: String(value),
      },
      {},
      now,
    ),
  );
  recordGoals(db, now);
  const include = Object.fromEntries(
    [
      "finance",
      "subscriptions",
      "products",
      "goals",
      "marketing",
      "health",
      "development",
      "alerts",
    ].map((k) => ["include_" + k, "yes"]),
  );
  for (const [product, cadence, back] of [
    ["", "monthly", 35],
    ["votic", "weekly", 8],
    ["", "daily", 2],
    ["", "monthly", 0],
  ])
    generateBriefing(
      db,
      { product, cadence, zone: "UTC", ...include },
      {},
      now - back * day,
    );
  for (const [product, cadence] of [
    ["", "weekly"],
    ["votic", "monthly"],
  ])
    saveSchedule(
      db,
      {
        product,
        cadence,
        weekday: "1",
        hour: "8",
        zone: "Europe/London",
        ...include,
      },
      {},
      now,
    );
}

export function seed(folder, now = Date.now()) {
  const db = new DatabaseSync(folder + "/prism.sqlite");
  migrate(db);
  for (const name of ["Relish", "Votic", "Spectra"])
    db.prepare("INSERT OR IGNORE INTO products VALUES (?,?)").run(
      name.toLowerCase(),
      name,
    );
  const month = iso(now).slice(0, 7);
  for (const step of [
    finance,
    subscriptions,
    analytics,
    marketing,
    email,
    product,
    plans,
  ])
    step(db, now, month);
  db.close();
}
