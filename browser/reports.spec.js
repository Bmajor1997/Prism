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
