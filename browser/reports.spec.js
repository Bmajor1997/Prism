import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// These tests read the workspace that browser/seed.js fills with synthetic
// records. They change little, so each one can run alone.
const url = process.env.PRISM_SAMPLE_URL;
test.use({ baseURL: url });
const problems = [];
const refused = [];
// Prism allows ten sign-ins a minute, so the tests here share one session.
let session = [];
test.beforeEach(async ({ page, context }) => {
  await context.addCookies(session);
  problems.length = 0;
  refused.length = 0;
  await page.clock.install({ time: new Date(process.env.PRISM_SAMPLE_CLOCK) });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) refused.push(r.status() + " " + r.url());
  });
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
});
test.afterEach(async ({ page }, info) => {
  // The job log alone should explain a failure. Every record here is synthetic.
  if (info.status !== info.expectedStatus)
    console.log(
      "Page at failure:",
      JSON.stringify({
        url: page.url(),
        refused,
        problems,
        text: await page
          .locator("main")
          .innerText({ timeout: 2000 })
          .then((t) => t.slice(0, 1500))
          .catch((e) => e.message),
      }),
    );
  expect(problems).toEqual([]);
});
const enter = async (page, hash) => {
  await page.goto("/#" + hash);
  await page.click("#login");
  await expect(page.locator("#login")).toBeHidden();
  const panel = page.locator("[data-insight]:visible").last();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Loading report…")).toHaveCount(0);
  session = await page.context().cookies();
  return panel;
};

test("goal cards explain limits, totals and history without confusing them", async ({
  page,
}) => {
  const panel = await enter(page, "page=Intelligence&section=Goals");
  const card = (name) =>
    panel.locator(".goal").filter({ has: page.getByRole("heading", { name }) });
  // A cost over its limit is over, not 102% complete.
  const costs = card("Keep monthly costs down");
  await expect(costs).toContainText(/limit \$5,000\.00/);
  await expect(costs).toContainText(/over · /);
  await expect(costs).not.toContainText("of the way");
  await expect(costs.locator("rect.over")).toHaveCount(1);
  await expect(costs.locator(".expected")).toHaveCount(0);
  const revenue = card("Revenue this half");
  await expect(revenue).toContainText(
    /% of the way · .* to go · \d+ days left/,
  );
  await expect(revenue.locator(".expected")).toHaveCount(1);
  // No data is said in words and draws no progress.
  const unknown = card("Spectra launch revenue");
  await expect(unknown.locator(".goal-value")).toContainText("Unavailable");
  await expect(unknown.locator("rect.bar")).toHaveCount(0);

  await panel.getByLabel("Show").focus();
  await panel.getByLabel("Show").selectOption("attention");
  await expect(card("Revenue this half")).toHaveCount(0);
  await expect(costs).toBeVisible();
  await expect(panel.getByLabel("Show")).toBeFocused();
  await panel.getByLabel("Show").selectOption("archived");
  await expect(panel.locator(".goal").first()).toContainText("Restore");
  await panel.getByLabel("Show").selectOption("");

  // Focus returns to the button after a dialog is dismissed.
  const edit = costs.getByRole("button", { name: "Edit" });
  await edit.press("Enter");
  const dialog = panel.getByRole("dialog");
  await expect(dialog.getByLabel("New target", { exact: true })).toHaveValue(
    "5000.00",
  );
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
});

test("a briefing opens from Home, reads as a report and can be found again", async ({
  page,
}) => {
  await enter(page, "page=Home");
  await expect(page.locator(".goals.compact .goal")).toHaveCount(4);
  await page.getByRole("button", { name: /Unread .* briefing ready/ }).click();
  const panel = page.locator("[data-insight]:visible");
  const report = panel.locator(".report");
  await expect(report.locator(".report-lead")).toContainText(
    /Net revenue was \$[\d,.]+, (up|down) [\d.]+% from the period before/,
  );
  await expect(report.getByText("Needs attention").first()).toBeVisible();
  const first = await report.getByRole("heading").first().textContent();
  await panel.getByRole("button", { name: "Mark read" }).click();
  await expect(
    panel.getByRole("button", { name: "Mark unread" }),
  ).toBeFocused();
  await expect(report.getByRole("heading").first()).toHaveText(first);
  await panel.getByRole("button", { name: "Mark unread" }).click();
  await expect(panel.getByRole("button", { name: "Mark read" })).toBeVisible();

  await panel.getByRole("button", { name: "Archive" }).click();
  await panel.getByLabel("Frequency").selectOption("weekly");
  const rows = panel.locator("[data-in=Archive]").getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Weekly");
  await panel.getByLabel("From").fill("2031-01-01");
  await panel.getByLabel("From").press("Enter");
  await expect(panel.getByText("No briefings match")).toBeVisible();
  await panel.getByLabel("From").fill("");
  await panel.getByLabel("From").press("Enter");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: "Open" }).click();
  await expect(report.locator(".report-kind")).toHaveText("Weekly briefing");
});

test("dialogs, dates, refreshes and print keep a report intact", async ({
  page,
}) => {
  const panel = await enter(page, "page=Finance&section=Planning");
  await panel.getByRole("button", { name: "Set cash and tax reserve" }).click();
  const dialog = panel.getByRole("dialog");
  await page.route("**/api/action/finance-plan", (route) => route.abort());
  await dialog.getByRole("button", { name: /^Save/ }).click();
  // The reason appears where the person is working.
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await panel.locator("summary").first().click();
  await expect(panel.locator("table").first()).toBeVisible();

  // A failed refresh keeps the figures that were already there.
  await page.route("**/api/view?*", (route) => route.abort());
  await panel.locator(".insight-output").evaluate((o) => o.refresh());
  await expect(panel.getByRole("alert").first()).toBeVisible();
  await expect(panel.locator("table").first()).toBeVisible();
  await page.unroute("**/api/view?*");

  await page.emulateMedia({ media: "print" });
  await expect(panel.locator("thead th").first()).toContainText("Month");
  await expect(panel.locator("thead button").first()).toBeVisible();
  await page.emulateMedia({ media: null });

  await page.evaluate(
    () => (location.hash = "page=Intelligence&section=Briefings"),
  );
  const shown = page.locator("[data-insight]:visible");
  await shown.getByRole("button", { name: "Archive" }).click();
  const from = shown.getByLabel("From");
  await from.focus();
  await page.keyboard.type("11012026");
  await expect(from).toHaveValue("2026-11-01");
  await page.keyboard.press("Enter");
  await expect(shown.locator("[data-in=Archive] li")).not.toHaveCount(0);
  // Opening one and then changing a schedule stays with the schedules.
  await from.fill("");
  await from.press("Enter");
  await shown.getByRole("button", { name: "Open" }).last().click();
  await expect(shown.locator(".report")).toBeVisible();
  await shown.getByRole("button", { name: "Schedules" }).click();
  await shown
    .getByRole("button", { name: "Change", exact: true })
    .first()
    .click();
  await shown.getByRole("button", { name: "Update schedule" }).click();
  await expect(page.locator("#status")).toHaveText("Schedule saved");
  await expect(
    shown.getByRole("heading", { name: "Briefing schedules" }),
  ).toBeVisible();
});

const screens = [
  ["Home", "", ""],
  ["Intelligence", "Goals", ""],
  ["Intelligence", "Briefings", ""],
  ["Finance", "Profitability", ""],
  ["Finance", "Profitability", "votic"],
  ["Finance", "Planning", ""],
  ["Finance", "Records & imports", ""],
  ["Finance", "Reconciliation", ""],
  ["Finance", "Subscriptions", ""],
  ["Intelligence", "User behavior", "votic"],
  ["Intelligence", "User behavior", "relish"],
  ["Intelligence", "User behavior", "spectra"],
  ["Intelligence", "Application health", ""],
  ["Intelligence", "Product comparison", ""],
  ["Intelligence", "Customer feedback", ""],
  ["Products", "Development", "votic"],
  ["Marketing", "Marketing Analytics", ""],
  ["Marketing", "Marketing Analytics", "votic"],
  ["Marketing", "Email marketing", ""],
  ["Marketing", "Email marketing", "votic"],
  ["Marketing", "Audience", ""],
  ["Marketing", "Audience", "votic"],
  ["Marketing", "Social media", ""],
  ["Marketing", "Social media", "votic"],
];
for (const [theme, width] of ["dark", "light"].flatMap((t) =>
  [1440, 768, 390].map((w) => [t, w]),
))
  test(`every report is accessible and fits ${width} · ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(120000);
    await page.addInitScript(
      (t) => localStorage.setItem("prism-theme", t),
      theme,
    );
    await enter(page, "page=Home");
    await page.evaluate(
      (t) => document.body.classList.toggle("dark", t === "dark"),
      theme,
    );
    await page.setViewportSize({ width, height: 900 });
    for (const [name, section, product] of screens) {
      const at = `${name} ${section} ${product} ${width}`;
      await page.evaluate(
        (h) => (location.hash = h),
        new URLSearchParams({ page: name, section, product }).toString(),
      );
      const panel = page.locator("[data-insight]:visible");
      await expect(panel.first(), at).toBeVisible();
      await expect(panel.getByText("Loading report…"), at).toHaveCount(0);
      const parts = panel.last().locator("[data-part]");
      for (let i = 0; i < Math.max(1, await parts.count()); i++) {
        if (await parts.count()) await parts.nth(i).click();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          at,
        ).toBe(true);
        if (width === 768) continue;
        const { violations } = await new AxeBuilder({ page })
          .include("[data-insight]:not([hidden])")
          .analyze();
        expect(violations.map((v) => [at, v.id, v.nodes[0].target])).toEqual(
          [],
        );
      }
    }
  });

test("a file is checked before it can be imported", async ({ page }) => {
  await enter(page, "page=Finance&section=Records+%26+imports");
  const panel = page.locator("[data-insight]:visible");
  const open = () =>
    panel.getByRole("button", { name: "Import revenue or expenses" }).click();
  const dialog = page.getByRole("dialog");
  const file = (rows) =>
    dialog.locator("input[type=file]").setInputFiles({
      name: "records.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "date,type,amount,category,reference\n" + rows.join("\n"),
      ),
    });
  let saves = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/action/records-import")) saves++;
  });
  await open();
  await dialog.getByLabel("Product").selectOption("relish");
  await file(["2026-11-03,revenue,12.50,subscription,zz-1", "bad,row,x,y,z"]);
  await dialog.getByRole("button", { name: "Check file", exact: true }).click();
  await expect(dialog.getByText(/1 row is corrected/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Import 1 row" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Back" }).click();
  await file([
    "2026-11-03,revenue,12.50,subscription,zz-1",
    "2026-11-04,expense,2.25,software,zz-2",
  ]);
  await dialog.getByRole("button", { name: "Check file", exact: true }).click();
  await expect(
    dialog.getByRole("row", { name: /Revenue.*USD.*\$12\.50/ }).first(),
  ).toBeVisible();
  expect(saves).toBe(0);
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(page.locator("#status")).toContainText("2 imported");
  expect(saves).toBe(1);
  // The same file again has nothing left to save.
  await open();
  await dialog.getByLabel("Product").selectOption("relish");
  await file([
    "2026-11-03,revenue,12.50,subscription,zz-1",
    "2026-11-04,expense,2.25,software,zz-2",
  ]);
  await dialog.getByRole("button", { name: "Check file", exact: true }).click();
  await expect(dialog.getByText(/nothing to import/)).toBeVisible();
});

test("the simulator follows each change and refuses bad values", async ({
  page,
}) => {
  await enter(page, "page=Finance&section=Planning");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByRole("button", { name: "Simulator", exact: true }).click();
  await expect(panel.getByText("Hypothetical")).toBeVisible();
  const card = panel
    .locator(".simulated article")
    .filter({ hasText: "Break-even subscribers" })
    .locator("strong");
  const before = await card.textContent();
  const price = panel.getByLabel("Monthly price (USD)", { exact: true });
  await price.fill("19.99");
  await expect(card).not.toHaveText(before);
  await expect(panel.getByLabel("Monthly price (USD) slider")).toHaveValue(
    "19.99",
  );
  await price.fill("");
  await expect(panel.getByRole("alert")).toContainText("monthly price");
  await expect(panel.locator(".simulated article")).toHaveCount(0);
});

test("row buttons keep working after a table is sorted", async ({ page }) => {
  await enter(page, "page=Finance&section=Records+%26+imports");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByRole("button", { name: /^Amount/ }).click();
  await panel
    .getByRole("button", { name: "Remove", exact: true })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toContainText("Remove 20");
});

test("a link shows its address before it is saved", async ({ page }) => {
  await enter(page, "page=Marketing&section=Marketing+Analytics&product=votic");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByRole("button", { name: "Tracked links" }).click();
  await panel.getByRole("button", { name: "Create a tracked link" }).click();
  const dialog = page.getByRole("dialog");
  const preview = dialog.locator("output");
  await expect(preview).toContainText("https:// landing page");
  await dialog.getByLabel("Campaign").selectOption({ label: "Spring launch" });
  await dialog.getByLabel("Landing page").fill("https://votic.example/new");
  await dialog.getByLabel("Source").fill("Partner Site");
  await dialog.getByLabel("Medium").fill("referral");
  const address =
    "https://votic.example/new?utm_source=partner-site&utm_medium=referral&utm_campaign=spring-launch";
  await expect(preview).toHaveText(address);
  await dialog.getByRole("button", { name: "Save tracked link" }).click();
  await expect(
    panel.getByRole("listitem").filter({ hasText: address }),
  ).toBeVisible();
});

test("a topic opens the feedback behind it", async ({ page }) => {
  await enter(page, "page=Intelligence&section=Customer+feedback");
  const panel = page.locator("[data-insight]:visible");
  const topic = panel
    .getByRole("listitem")
    .filter({ hasText: "items," })
    .first();
  const count = (await topic.textContent()).match(/(\d+) items/)[1];
  await topic.getByRole("button", { name: "Show items" }).click();
  await expect(panel.locator('select[name="topic"]')).not.toHaveValue("");
  const found = Number(
    (
      await panel.getByRole("heading", { name: / items?$/ }).textContent()
    ).split(" ")[0],
  );
  // The topic covers 90 days and the list covers every date.
  expect(found).toBeGreaterThanOrEqual(Number(count));
});

test("an email is reviewed in steps and refused while setup is open", async ({
  page,
}) => {
  await enter(page, "page=Marketing&section=Email+marketing&product=votic");
  const panel = page.locator("[data-insight]:visible");
  await expect(
    panel.getByText(/cannot be sent for this product/),
  ).toBeVisible();
  const card = panel.getByRole("listitem").filter({ hasText: "Summer update" });
  await card.getByRole("button", { name: "Review and approve" }).click();
  const dialog = page.getByRole("dialog", { name: "Review Summer update" });
  await expect(dialog).toContainText("Hello there,");
  await dialog.getByRole("button", { name: "Phone" }).click();
  const preview = dialog.getByRole("region", { name: "Preview" });
  expect((await preview.boundingBox()).width).toBeLessThanOrEqual(341);
  await dialog.getByRole("button", { name: "Next" }).click();
  const eligible = await dialog
    .locator(".facts div")
    .filter({ hasText: "Eligible" })
    .locator("dd")
    .textContent();
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog).toContainText("No. Finish the steps under Sender first");
  await dialog.getByRole("button", { name: "Next" }).click();
  const count = dialog.getByLabel("Number of recipients");
  await expect(count).toHaveValue("");
  await count.fill(eligible);
  await dialog.getByLabel(/Send to real recipients/).check();
  await dialog.getByRole("button", { name: "Approve delivery" }).click();
  await expect(dialog.getByRole("alert")).toContainText("switched off");
});

test("message text is shown and never run", async ({ page }) => {
  await page.route("**/api/view?name=email*", async (route) => {
    const response = await route.fetch();
    const view = await response.json();
    const [item] = view.visuals.find((v) => v.type === "emails").items;
    item.message.body = item.message.subject =
      '<img src="/x" onerror="window.ran=1"><b>bold</b>';
    await route.fulfill({ response, json: view });
  });
  await enter(page, "page=Marketing&section=Email+marketing&product=votic");
  const card = page.locator("[data-insight]:visible .boards > li").first();
  await card.getByText("Preview message").click();
  await expect(card.locator(".proof-body")).toContainText("<b>bold</b>");
  await expect(card.locator("img, .proof-body b")).toHaveCount(0);
  expect(await page.evaluate(() => window.ran)).toBeUndefined();
});

test("a video is checked, uploaded and scheduled, then cancelled", async ({
  page,
}) => {
  await enter(page, "page=Marketing&section=Social+media&product=votic");
  const panel = page.locator("[data-insight]:visible");
  await panel
    .getByRole("button", { name: "Publish an approved video" })
    .click();
  const dialog = page.getByRole("dialog");
  const next = dialog.getByRole("button", { name: "Next" });
  await dialog.locator("[name=instagram]").selectOption({ index: 1 });
  await next.click();
  // A header is enough for the server. This browser cannot play it.
  await dialog.getByLabel("MP4 video").setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.concat([
      Buffer.from("\0\0\0\x18ftypmp42"),
      Buffer.alloc(3000),
    ]),
  });
  await expect(dialog.getByText(/clip\.mp4/)).toContainText("cannot play");
  await next.click();
  // Only the fields of the chosen platform are shown.
  await expect(dialog.getByLabel("Instagram account")).toBeVisible();
  await expect(dialog.getByLabel("YouTube account")).toBeHidden();
  await expect(dialog.getByLabel("Made for children")).toBeHidden();
  await dialog.getByLabel(/Publish time/).fill("2026-11-28T09:00");
  await next.click();
  await expect(dialog.locator("[data-summary]")).toContainText("clip.mp4");
  await expect(dialog.locator("[data-summary]")).toContainText(
    "2026-11-28 09:00 UTC",
  );
  await dialog.getByLabel(/Publish this video/).check();
  await dialog.getByRole("button", { name: "Schedule publication" }).click();
  await expect(page.locator("#status")).toContainText(
    "not published until the platform confirms it",
  );
  const waiting = panel
    .locator(".stage")
    .filter({ hasText: "Scheduled" })
    .getByRole("listitem")
    .filter({ hasText: "Nov 28, 2026" });
  await waiting.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel publication" })
    .click();
  await expect(page.locator("#status")).toContainText("Publication cancelled");
});

test("the content calendar shows publications and filters by platform", async ({
  page,
}) => {
  await page.goto("/#page=Marketing&section=Content+calendar");
  await page.click("#login");
  const plan = page.locator("#plan");
  await expect(plan.getByRole("status")).toContainText("have a date");
  const entries = plan.locator(".plan-entry");
  const all = await entries.count();
  await expect(plan.getByText("Published", { exact: true })).not.toHaveCount(0);
  await plan.getByLabel("Platform").selectOption("youtube");
  const some = await entries.count();
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(all);
  await expect(
    page.locator('.content-item:not([data-platform="youtube"]):visible'),
  ).toHaveCount(0);
  // The filter belongs to the calendar and ends when another tab opens.
  await page.getByRole("button", { name: "Social media" }).click();
  await expect(
    page.locator('.content-item[data-platform="instagram"]:visible'),
  ).not.toHaveCount(0);
  await expect(
    page.locator('form[data-form="content"] option:disabled', {
      hasText: "email",
    }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Content calendar" }).click();
  await expect(plan.getByLabel("Platform")).toHaveValue("");
  await expect(plan.getByLabel("Platform")).toBeEnabled();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(
    (await new AxeBuilder({ page }).include("#plan").analyze()).violations,
  ).toEqual([]);
});

test("closing the dialog before the upload sends no video", async ({
  page,
}) => {
  let uploads = 0,
    release;
  const held = new Promise((done) => (release = done));
  await page.route("**/api/publish-file", (route) => {
    uploads++;
    return route.abort();
  });
  await page.route("**/api/action/publish-check", async (route) => {
    await held;
    await route.fulfill({ json: {} });
  });
  await enter(page, "page=Marketing&section=Social+media&product=votic");
  await page
    .locator("[data-insight]:visible")
    .getByRole("button", { name: "Publish an approved video" })
    .click();
  const dialog = page.getByRole("dialog");
  const next = dialog.getByRole("button", { name: "Next" });
  // One approved item is needed before the next step.
  await next.click();
  await expect(dialog.getByLabel("MP4 video")).toBeHidden();
  await dialog.locator("[name=youtube]").selectOption({ index: 1 });
  await dialog.locator("[name=instagram]").selectOption({ index: 1 });
  await expect(dialog.locator(".proof:visible")).toHaveCount(2);
  await next.click();
  await dialog.getByLabel("MP4 video").setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.alloc(2000),
  });
  await next.click();
  await dialog.locator("[name=kids]").selectOption("no");
  await next.click();
  await dialog.getByLabel(/Publish this video/).check();
  const checked = page.waitForRequest("**/api/action/publish-check");
  await dialog.getByRole("button", { name: "Schedule publication" }).click();
  await checked;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // Opening the form again does not revive the attempt that was cancelled.
  await page
    .locator("[data-insight]:visible")
    .getByRole("button", { name: "Publish an approved video" })
    .click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("form")).not.toHaveAttribute("aria-busy");
  const answered = page.waitForResponse("**/api/action/publish-check");
  release();
  await answered;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  expect(uploads).toBe(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  // The new attempt works like any other.
  await dialog.getByRole("button", { name: "Schedule publication" }).click();
  await expect.poll(() => uploads).toBe(1);
});

test("contacts are found by name, address and state across pages", async ({
  page,
}) => {
  await enter(page, "page=Marketing&section=Audience&product=votic");
  const panel = page.locator("[data-insight]:visible");
  const rows = panel.locator(".people > li");
  await expect(rows).toHaveCount(25);
  await panel.getByRole("button", { name: "Next" }).first().click();
  await expect(panel.getByText("Page 2 of").first()).toBeVisible();
  // A search starts again at the first page and keeps its field focused.
  const search = panel.getByLabel("Search name or address");
  await search.fill("PERSON 24");
  await search.press("Enter");
  await expect(rows).toHaveCount(7);
  await expect(search).toBeFocused();
  await search.fill("");
  await panel.getByLabel("State").selectOption("blocked");
  await expect(rows).not.toHaveCount(7);
  await expect(rows.first()).toContainText(
    /Spam complaint|Permanent bounce|Suppressed/,
  );
  await expect(panel.locator(".people")).not.toContainText("Can be emailed");
  await search.fill("nobody-here");
  await search.press("Enter");
  await expect(panel.getByText("Nobody matches these filters.")).toBeVisible();
  await panel.getByLabel("State").selectOption("");
  await search.fill("");
  await search.press("Enter");
  await expect(rows).toHaveCount(25);
  // A form opened straight after typing is not lost to the search.
  await search.fill("person1@");
  await panel.getByRole("button", { name: "Add a contact" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Someone new");
  await page.waitForTimeout(500);
  await expect(dialog.getByLabel("Name")).toHaveValue("Someone new");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveCount(1);
});

test("one message becomes a draft for each platform and is approved as read", async ({
  page,
}) => {
  await enter(page, "page=Marketing&section=Social+media&product=votic");
  const panel = page.locator("[data-insight]:visible");
  // Adapting a post that exists does not touch a draft that was left open.
  const start = panel.getByRole("button", { name: "Prepare a video post" });
  const box = page.getByRole("dialog");
  await start.click();
  await box.locator("[name=name]").fill("Left for later");
  await box.getByRole("button", { name: "Cancel" }).click();
  await panel
    .getByRole("button", { name: "Adapt for other platforms" })
    .first()
    .click();
  await expect(box.locator("[name=name]")).not.toHaveValue("Left for later");
  await box.getByRole("button", { name: "Cancel" }).click();
  await start.click();
  await expect(box.locator("[name=name]")).toHaveValue("Left for later");
  await box.getByRole("button", { name: "Cancel" }).click();
  await panel.getByRole("button", { name: "Prepare a video post" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title", { exact: true }).fill("Winter update");
  await dialog.getByLabel("Caption", { exact: true }).fill("Shared words");
  await dialog.getByLabel("Campaign").selectOption("Spring launch");
  await dialog.getByRole("button", { name: "Next" }).click();
  for (const name of ["youtube", "instagram", "tiktok"])
    await dialog.locator(`[name=${name}]`).selectOption("no");
  const save = dialog.getByRole("button", { name: "Save drafts" });
  await save.click();
  await expect(dialog).toBeVisible();
  await dialog.locator("[name=youtube]").selectOption("own");
  await expect(dialog.getByLabel("YouTube title")).toHaveValue("Winter update");
  await dialog.getByLabel("YouTube caption").fill("Words for YouTube");
  // Text that nobody changed still follows the shared text.
  await dialog.getByRole("button", { name: "Back" }).click();
  await dialog.locator("[name=name]").fill("Winter update 2");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByLabel("YouTube title")).toHaveValue(
    "Winter update 2",
  );
  // Trying the shared text keeps what was written.
  await dialog.locator("[name=youtube]").selectOption("same");
  await dialog.locator("[name=youtube]").selectOption("own");
  await expect(dialog.getByLabel("YouTube caption")).toHaveValue(
    "Words for YouTube",
  );
  await dialog.locator("[name=instagram]").selectOption("same");
  await save.click();
  const items = panel.locator(".stage li").filter({ hasText: "Winter update" });
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Spring launch");
  const item = items.filter({ hasText: "YouTube" });
  await item.getByRole("button", { name: "Send for review" }).click();
  await dialog.getByRole("button", { name: "Send for review" }).click();
  await expect(item.getByRole("button", { name: "Approve" })).toBeVisible();
  await start.click();
  await box.locator("[name=name]").fill("Still being written");
  await box.getByRole("button", { name: "Cancel" }).click();
  // Another window changes the text while this one shows the older version.
  const state = await (await page.request.get("/api/state")).json();
  const saved = state.content.find((c) => c.body === "Words for YouTube");
  await page.request.post("/api/content-edit", {
    headers: { Origin: url },
    data: {
      id: saved.id,
      product: "votic",
      title: saved.title,
      body: "Newer words",
    },
  });
  await item.getByRole("button", { name: "Approve" }).click();
  await dialog.getByLabel(/I have read/).check();
  await dialog.getByRole("button", { name: "Approve text" }).click();
  await expect(dialog.getByRole("alert")).toContainText("has changed");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // The row is brought up to date and the draft beside it is still there.
  await expect(
    item.getByRole("button", { name: "Send for review" }),
  ).toBeVisible();
  await start.click();
  await expect(box.locator("[name=name]")).toHaveValue("Still being written");
  await box.getByRole("button", { name: "Cancel" }).click();
  await item.getByRole("button", { name: "Send for review" }).click();
  await expect(dialog.locator(".proof-body")).toHaveText("Newer words");
  await dialog.getByRole("button", { name: "Send for review" }).click();
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(dialog.locator(".proof-body")).toHaveText("Newer words");
  await dialog.getByLabel(/I have read/).check();
  await dialog.getByRole("button", { name: "Approve text" }).click();
  await expect(item).toContainText("Approved");
  await expect(item.getByRole("button", { name: "Publish" })).toBeVisible();
});

test("campaign trends keep each measure and campaign apart", async ({
  page,
}) => {
  await enter(page, "page=Marketing&section=Marketing+Analytics&product=votic");
  const panel = page.locator("[data-insight]:visible").last();
  await expect(panel.getByText("Conversions over time")).toBeVisible();
  await panel.getByRole("button", { name: "Campaigns", exact: true }).click();
  await panel.getByLabel("Measure over time").selectOption("estimated");
  await expect(
    panel
      .getByRole("heading", { name: "Estimated revenue by campaign" })
      .first(),
  ).toBeVisible();
  await expect(panel.getByText("does not prove").first()).toBeVisible();
  await panel
    .locator("[data-filters] [name=campaign]")
    .selectOption({ index: 1 });
  await expect(panel.locator(".block-trend:visible .legend")).toHaveCount(0);
});

test("thousands of items stay quick, and their forms open on demand", async ({
  page,
}) => {
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const state = await response.json();
    const [item] = state.content;
    state.content = Array.from({ length: 2000 }, (_, i) => ({
      ...item,
      id: "many" + i,
      title: "Item " + i,
      status: "draft",
      scheduled: null,
    }));
    await route.fulfill({ response, json: state });
  });
  await enter(page, "page=Marketing&section=Audience&product=votic");
  await page.getByRole("button", { name: "Content calendar" }).click();
  await expect(page.locator(".content-item")).toHaveCount(2000);
  const forms = page.locator('.content-item form[data-form="content-status"]');
  await expect(forms).toHaveCount(40);
  const last = page.locator("#content-many1999");
  await last.getByRole("button", { name: "Edit or schedule" }).click();
  await expect(last.getByText("Edit content and revisions")).toBeFocused();
  const sent = page.waitForRequest("**/api/content-status");
  await page.route("**/api/content-status", (route) => route.abort());
  await last.getByRole("button", { name: "Update content" }).click();
  expect((await sent).postDataJSON().id).toBe("many1999");
});

test("a redraw keeps the search that is being typed", async ({ page }) => {
  await enter(page, "page=Marketing&section=Audience&product=votic");
  const panel = page.locator("[data-insight]:visible");
  const search = panel.getByLabel("Search name or address");
  await expect(search).toBeVisible();
  let release;
  const held = new Promise((done) => (release = done));
  const asked = [];
  await page.route("**/api/view?*", async (route) => {
    asked.push(new URL(route.request().url()).searchParams.get("q"));
    if (asked.length === 1) await held;
    await route.continue();
  });
  await panel.getByLabel("State").selectOption("subscribed");
  await search.pressSequentially("per");
  release();
  await expect(
    panel.getByRole("heading", { name: /207 contacts/ }),
  ).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("per");
  await page.keyboard.type("son1@");
  expect(asked).toEqual([""]);
  await search.press("Enter");
  await expect(panel.locator(".people > li")).toHaveCount(1);
  expect(asked).toEqual(["", "person1@"]);
  // The cursor stays at the end, and a space the server drops changes nothing.
  await search.fill("person ");
  await search.press("Enter");
  await expect(
    panel.getByRole("heading", { name: /207 contacts/ }),
  ).toBeVisible();
  await expect(search).toHaveValue("person");
  await page.keyboard.type("2");
  await expect(search).toHaveValue("person2");
  await search.fill("person");
  await panel.getByRole("button", { name: "Next" }).first().click();
  await expect(panel.getByText(/Page 2 of/).first()).toBeVisible();
  await page.waitForTimeout(300);
  await expect(panel.getByText(/Page 2 of/).first()).toBeVisible();
  await panel.getByLabel("State").selectOption("");
  await expect(panel.getByText(/Page 1 of/).first()).toBeVisible();
  // A search that was cleared while it loaded stays cleared.
  await page.unroute("**/api/view?*");
  let finish;
  const waiting = new Promise((done) => (finish = done));
  await page.route("**/api/view?*", async (route) => {
    await waiting;
    await route.continue();
  });
  await search.fill("person3@");
  await search.press("Enter");
  await search.fill("");
  finish();
  await expect(panel.locator(".people > li")).toContainText([
    "person3@example.com",
  ]);
  await expect(search).toHaveValue("");
  await page.unroute("**/api/view?*");
  await search.blur();
  await expect(panel.locator(".people > li")).toHaveCount(25);
  // A search that failed is sent again when the field is left.
  await page.route("**/api/view?*", (route) => route.abort());
  await search.fill("person2@");
  await search.press("Enter");
  await expect(panel.getByRole("alert")).toBeVisible();
  await page.unroute("**/api/view?*");
  const again = page.waitForRequest(/q=person2/);
  await search.blur();
  await again;
  // So is one left after a press whose release the page never saw.
  await expect(panel.locator(".people > li").first()).toContainText("person2");
  await page.evaluate(() => dispatchEvent(new PointerEvent("pointerdown")));
  await search.fill("person4@");
  await search.blur();
  await page.mouse.move(300, 300);
  await expect(panel.locator(".people > li")).toContainText([
    "person4@example.com",
  ]);
  // The wait ended with it, so a later click does not bring that search back.
  await search.fill("person5@");
  await search.press("Enter");
  await expect(panel.locator(".people > li")).toContainText([
    "person5@example.com",
  ]);
  await panel.getByRole("heading", { name: "1 contact" }).click();
  await page.waitForTimeout(300);
  await expect(search).toHaveValue("person5@");
  // Neither does a search that was still waiting when a newer one was made.
  await search.fill("person7@");
  await page.evaluate(() => dispatchEvent(new PointerEvent("pointerdown")));
  await search.blur();
  await search.focus();
  await search.fill("person8@");
  await search.press("Enter");
  await expect(panel.locator(".people > li")).toContainText([
    "person8@example.com",
  ]);
  await page.mouse.move(400, 400);
  await page.waitForTimeout(300);
  await expect(search).toHaveValue("person8@");
  // A long press on a button still reaches it.
  await search.fill("person6@");
  await panel.getByRole("button", { name: "Add a contact" }).hover();
  await page.mouse.down();
  await page.waitForTimeout(1200);
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("a refresh nobody asked for leaves a draft alone", async ({ page }) => {
  await enter(page, "page=Marketing&section=Audience&product=votic");
  const panel = page.locator("[data-insight]:visible");
  const dialog = page.getByRole("dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const add = panel.getByRole("button", { name: "Add a contact" });
  await add.click();
  await dialog.getByLabel("Name").fill("Half written");
  await cancel.click();
  await page.route("**/api/action/contact-consent", (route) => route.abort());
  let views = 0;
  await page.route("**/api/view?*", async (route) => {
    views++;
    await new Promise((done) => setTimeout(done, 700));
    await route.continue();
  });
  // Two refused actions close while the first refresh is still loading.
  for (const source of ["Form", "Letter"]) {
    await panel.getByRole("button", { name: "Record consent" }).first().click();
    await dialog.getByLabel("Where it is recorded").fill(source);
    await dialog.getByRole("button", { name: "Record consent" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await cancel.click();
  }
  await expect.poll(() => views).toBe(2);
  await expect(panel.locator(".insight-output")).not.toHaveAttribute(
    "aria-busy",
  );
  await add.click();
  await expect(dialog.getByLabel("Name")).toHaveValue("Half written");
  await cancel.click();
  // A filter was asked for, so its report is always shown.
  await panel.getByLabel("State").selectOption("blocked");
  await expect(
    panel.getByRole("heading", { name: /12 contacts/ }),
  ).toBeVisible();
  // A refused action while a filter loads neither replaces nor loses it.
  await panel.getByLabel("State").selectOption("subscribed");
  await panel.getByRole("button", { name: "Record consent" }).first().click();
  await dialog.getByLabel("Where it is recorded").fill("Form");
  await dialog.getByRole("button", { name: "Record consent" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  const before = views;
  await cancel.click();
  await expect(
    panel.getByRole("heading", { name: /207 contacts/ }),
  ).toBeVisible();
  // The latest report follows it. The row is filtered out, so its heading has
  // the focus.
  await expect.poll(() => views).toBe(before + 1);
  await expect(panel.locator(".insight-output")).not.toHaveAttribute(
    "aria-busy",
  );
  await expect(panel.locator("h3").first()).toBeFocused();
});
