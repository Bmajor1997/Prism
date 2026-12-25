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
  await form.getByRole("button", { name: "Import records" }).click();
  await expect(form.getByRole("alert")).toHaveText("Row 2: Invalid amount");
  await upload(
    "2025-03-01,revenue,200,subscription,Plans\n2025-03-02,expense,50,hosting,=1+1",
  );
  await form.getByRole("button", { name: "Import records" }).click();
  await expect(page.locator("#status")).toContainText("2 imported");
  await expect(panel.getByRole("cell", { name: "=1+1" })).toBeVisible();
  const pending = page.waitForEvent("download");
  await panel.getByRole("button", { name: /records this month CSV/ }).click();
  const csv = await readFile(await (await pending).path(), "utf8");
  expect(csv).toContain("'=1+1,50.00");

  const tab = (name) =>
    page.locator("#tabs").getByRole("button", { name, exact: true }).click();
  await tab("Profitability");
  await expect(
    panel.getByRole("row", { name: "Estimated operating profit $150.00" }),
  ).toBeVisible();
  await tab("Planning");
  await panel.getByText("Simulate pricing and growth").click();
  for (const [label, value] of [
    ["Current subscribers", "100"],
    ["New subscribers per month", "10"],
    ["Monthly churn (%)", "5"],
    ["Fixed monthly costs (USD)", "300"],
  ])
    await panel.getByLabel(label).fill(value);
  await panel.getByRole("button", { name: "Run simulation" }).click();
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
  await panel.getByText("How this is calculated").click();
  await expect(
    panel.getByText(/No analytics source is assigned/),
  ).toBeVisible();
  await panel.getByText("Set event names").click();
  await panel.getByLabel(/Funnel steps/).fill("Sign up = signed_up");
  await panel.getByRole("button", { name: "Save event names" }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "A funnel needs at least two steps",
  );
  await panel
    .getByLabel(/Funnel steps/)
    .fill("Sign up = signed_up\nPaid = purchase");
  await panel.getByRole("button", { name: "Save event names" }).click();
  await expect(
    panel.getByRole("row", { name: /Paid purchase Funnel/ }),
  ).toBeVisible();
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
