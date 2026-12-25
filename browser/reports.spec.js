import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// These tests read the workspace that browser/seed.js fills with synthetic
// records. They change little, so each one can run alone.
const url = process.env.PRISM_SAMPLE_URL;
test.use({ baseURL: url });
const problems = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  await page.clock.install({ time: new Date(process.env.PRISM_SAMPLE_CLOCK) });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
});
test.afterEach(() => expect(problems).toEqual([]));
const enter = async (page, hash) => {
  await page.goto("/#" + hash);
  await page.click("#login");
  const panel = page.locator("[data-insight]:visible").last();
  await expect(panel.getByText("Loading report…")).toHaveCount(0);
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
  await panel.getByLabel("From").press("Tab");
  await expect(panel.getByText("No briefings match")).toBeVisible();
  await panel.getByLabel("From").fill("");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: "Open" }).click();
  await expect(report.locator(".report-kind")).toHaveText("Weekly briefing");
});

const screens = [
  ["Home", "", ""],
  ["Intelligence", "Goals", ""],
  ["Intelligence", "Briefings", ""],
];
for (const theme of ["dark", "light"])
  test(
    "every report is accessible and fits each width · " + theme,
    async ({ page }) => {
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
      for (const width of [1440, 768, 390]) {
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
            expect(
              violations.map((v) => [at, v.id, v.nodes[0].target]),
            ).toEqual([]);
          }
        }
      }
    },
  );
