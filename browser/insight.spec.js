import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("owner records, imports, reviews and exports financial results", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.goto("/#page=Finance&section=Records+%26+imports&month=2025-03");
  await page.click("#login");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByText("Import revenue or expenses", { exact: true }).click();
  const form = panel.locator("form", { hasText: "CSV file" });
  await form.getByLabel("Product").selectOption("relish");
  const upload = (rows) =>
    form.getByLabel("CSV file").setInputFiles({
      name: "records.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("date,type,amount,category,description\n" + rows),
    });
  await upload("2025-03-01,revenue,bad,subscription,x");
  await form.getByRole("button", { name: "Check file", exact: true }).click();
  await expect(
    form.getByRole("cell", { name: "Invalid amount" }),
  ).toBeVisible();
  await form.getByRole("button", { name: "Back" }).click();
  await upload(
    "2025-03-01,revenue,200,subscription,Plans\n2025-03-02,expense,50,hosting,=1+1",
  );
  await form.getByRole("button", { name: "Check file", exact: true }).click();
  await form.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(page.locator("#status")).toContainText("2 imported");
  await expect(panel.getByRole("cell", { name: "=1+1" })).toBeVisible();
  const pending = page.waitForEvent("download");
  await panel.getByRole("button", { name: /records this month CSV/ }).click();
  const csv = await readFile(await (await pending).path(), "utf8");
  expect(csv).toContain("'=1+1,50.00");

  const tab = (name) =>
    page.locator("#tabs").getByRole("button", { name, exact: true }).click();
  await tab("Profitability");
  await panel.locator("summary").getByText("Profit statement").click();
  await expect(
    panel.getByRole("row", { name: "Estimated operating profit $150.00" }),
  ).toBeVisible();
  await tab("Planning");
  await panel.getByRole("button", { name: "Simulator", exact: true }).click();
  for (const [label, value] of [
    ["Current subscribers", "100"],
    ["New subscribers per month", "10"],
    ["Monthly churn (%)", "5"],
    ["Fixed monthly costs (USD)", "300"],
  ])
    await panel.getByLabel(label, { exact: true }).fill(value);
  await expect(
    panel.getByRole("row", { name: /^Expected case/ }),
  ).toBeVisible();
  await tab("Reconciliation");
  await expect(panel.getByText("Import bank statement")).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["Profitability", "Planning", "Reconciliation"]) {
      await tab(name);
      await expect(panel.getByText("How this is calculated")).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        name + width,
      ).toBeTruthy();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations
          .filter((v) => ["critical", "serious"].includes(v.impact))
          .map((v) => [v.id, v.nodes[0].target]),
      ).toEqual([]);
      await page.screenshot({
        path: info.outputPath(name + width + ".png"),
        fullPage: true,
      });
    }
  }
  expect(errors).toEqual([]);
});

test("product intelligence explains missing sources and saves event names", async ({
  page,
}) => {
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.goto("/#page=Intelligence&section=User+behavior&product=votic");
  await page.click("#login");
  const panel = page.locator("[data-insight]:visible");
  await expect(
    panel.getByText(/No analytics source is assigned/),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Funnel and features" }).click();
  await panel.getByRole("button", { name: "Set event names" }).click();
  const events = page.getByRole("dialog");
  const step = async (n, name, event) => {
    await events.getByLabel(`Step ${n} name`).fill(name);
    await events
      .getByLabel("Event")
      .nth(n - 1)
      .fill(event);
  };
  await step(1, "Paid", "purchase");
  await events.getByRole("button", { name: "Save event names" }).click();
  await expect(events.getByRole("alert")).toHaveText(
    "A funnel needs at least two steps",
  );
  await events.getByRole("button", { name: "Add step" }).click();
  await expect(events.getByLabel("Step 2 name")).toBeFocused();
  await step(2, "Sign up", "signed_up");
  await events.getByRole("button", { name: "Move step 2 up" }).click();
  await expect(events.getByLabel("Step 1 name")).toHaveValue("Sign up");
  await events.getByRole("button", { name: "Save event names" }).click();
  await expect(
    panel.getByRole("listitem").filter({ hasText: "2. Paid" }),
  ).toContainText("Not checked yet");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [pageName, tab] of [
      ["Intelligence", "Product comparison"],
      ["Intelligence", "Application health"],
      ["Intelligence", "Customer feedback"],
      ["Products", "Development"],
      ["Products", "Analytics"],
      ["Products", "Feedback"],
      ["Products", "Marketing"],
      ["Marketing", "Marketing Analytics"],
      ["Marketing", "Email marketing"],
      ["Marketing", "Social media"],
    ]) {
      await page.evaluate(
        (h) => (location.hash = h),
        "page=" + pageName + "&section=" + tab + "&product=votic",
      );
      await expect(panel.getByText("How this is calculated")).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        tab + width,
      ).toBeTruthy();
      const { violations } = await new AxeBuilder({ page })
        .include("[data-insight]:not([hidden])")
        .analyze();
      expect(violations.map((v) => [tab, v.id, v.nodes[0].target])).toEqual([]);
    }
  }
});

test("owner sets a goal and reads a briefing from the overview", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.goto("/#page=Intelligence&section=Goals");
  await page.click("#login");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByText("Add a goal", { exact: true }).click();
  const goal = panel.locator("form", { hasText: "Save goal" });
  const next = goal.getByRole("button", { name: "Next" });
  await expect(goal.locator("[name=unit]")).toBeHidden();
  await goal.locator("[name=metric]").selectOption("custom");
  await goal.locator("[name=unit]").selectOption("n");
  await next.click();
  // A step is not left before its required fields are filled in.
  await next.click();
  await expect(goal.locator("[name=target]")).toBeFocused();
  await goal.locator("[name=target]").fill("40");
  await next.click();
  await goal.locator("[name=cadence]").selectOption("monthly");
  // The monthly briefing covers last month, so the goal starts there.
  const last = new Date();
  last.setUTCDate(0);
  const lastDay = last.toISOString().slice(0, 10);
  await goal.locator("[name=starts]").fill(lastDay.slice(0, 7) + "-01");
  await goal.getByRole("button", { name: "Save goal" }).click();
  await expect(goal.getByRole("alert")).toContainText("Name a custom goal");
  await goal.getByRole("button", { name: "Back" }).click();
  await goal.getByRole("button", { name: "Back" }).click();
  await goal.locator("[name=name]").fill("Store reviews");
  await next.click();
  await next.click();
  await goal.getByRole("button", { name: "Save goal" }).click();
  const saved = panel
    .getByRole("listitem")
    .filter({ hasText: "Store reviews" });
  await expect(saved).toContainText("Record a value for this period");
  await saved.getByRole("button", { name: "Record value" }).click();
  await panel.getByLabel("Value so far").fill("45");
  await panel
    .getByRole("dialog")
    .getByRole("button", { name: "Record value" })
    .click();
  await expect(saved.locator(".status")).toHaveText("Achieved");
  await expect(saved).toContainText("45target 40");
  await panel.getByText("Record a custom value").click();
  const record = panel.locator("form", { hasText: "Record value" });
  await record.locator("[name=date]").fill(lastDay);
  await record.getByLabel("Value so far").fill("41");
  await record.getByRole("button", { name: "Record value" }).click();
  await expect(record.getByLabel("Value so far")).toBeHidden();

  const open = (hash) => page.evaluate((h) => (location.hash = h), hash);
  await open("page=Intelligence&section=Briefings");
  await panel.getByText("Generate a briefing now").click();
  const now = panel.locator("form", { hasText: "Generate briefing" });
  await now.locator("[name=cadence]").selectOption("monthly");
  await now.getByRole("button", { name: "Generate briefing" }).click();
  await expect(
    panel.locator(".is-good").getByText("Goal achieved · Store reviews"),
  ).toBeVisible();
  await panel
    .locator(".is-good")
    .getByRole("link", { name: "Open Goals" })
    .click();
  await expect(panel.getByText("Business goals")).toBeVisible();
  await open("page=Intelligence&section=Briefings");
  await panel.getByRole("button", { name: "Schedules" }).click();
  await panel.getByText("Schedule briefings", { exact: true }).click();
  await panel.getByRole("button", { name: "Save schedule" }).click();
  await expect(
    panel.getByRole("heading", { name: "Briefing schedules" }),
  ).toBeVisible();
  await expect(panel.getByRole("listitem")).toContainText(
    /Weekly · Whole business.*Active/,
  );
  await panel.getByRole("button", { name: "Change", exact: true }).click();
  await expect(panel.getByRole("dialog")).toContainText(
    "Change weekly schedule",
  );
  await page.keyboard.press("Escape");

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const hash of [
      "page=Intelligence&section=Goals",
      "page=Intelligence&section=Briefings",
      "page=Home",
    ]) {
      await open(hash);
      await expect(
        panel.getByText(
          hash === "page=Home" ? "All goals" : "How this is calculated",
        ),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        hash + width,
      ).toBeTruthy();
      const { violations } = await new AxeBuilder({ page })
        .include("[data-insight]:not([hidden])")
        .analyze();
      expect(violations.map((v) => [hash, v.id, v.nodes[0].target])).toEqual(
        [],
      );
      await page.screenshot({
        path: info.outputPath(hash.split("=").at(-1) + width + ".png"),
        fullPage: true,
      });
    }
  }
  expect(errors).toEqual([]);
});
