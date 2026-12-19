import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("unlock, create application and campaign, scope products and record financial data", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.getByRole("status")).toContainText("Local records loaded");
  await page
    .getByLabel("Application name")
    .fill("Browser Product " + Date.now());
  await page.getByRole("button", { name: "Add Application" }).click();
  await expect(
    page.getByRole("button", { name: /Browser Product/ }),
  ).toBeVisible();
  await page.getByLabel("Campaign name").fill("Browser launch");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByText("Browser launch · draft")).toBeVisible();
  await page.getByRole("button", { name: "Marketing", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Launch announcement");
  await page
    .getByLabel("Content body", { exact: true })
    .fill("A new perspective on your business.");
  await page.getByRole("button", { name: "Save content draft" }).click();
  const content = page
    .locator(".content-item")
    .filter({ hasText: "Launch announcement" });
  await expect(content).toContainText("draft");
  await content.getByRole("button", { name: "Update content" }).click();
  await expect(content).toContainText("review");
  await content.getByLabel("Next action").selectOption("approved");
  await content.getByRole("button", { name: "Update content" }).click();
  await expect(content).toContainText("approved");
  await content.getByLabel("Next action").selectOption("scheduled");
  await content.getByLabel("Schedule (UTC)").fill("2099-12-01T12:00");
  await content.getByRole("button", { name: "Update content" }).click();
  await page.getByLabel("Reporting month").fill("2099-12");
  await expect(content).toContainText("2099-12-01T12:00:00Z");
  await page.getByLabel("Reporting month").fill("2026-12");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await page.getByLabel("Amount (USD)").fill("125.50");
  await page.getByLabel("Date", { exact: true }).fill("2026-12-18");
  await page.getByRole("button", { name: "Save record" }).click();
  await expect(
    page.getByRole("cell", { name: "$125.50", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.getByRole("button", { name: /Browser Product/ }).click();
  await expect(
    page.getByLabel("Product", { exact: true }).first(),
  ).not.toHaveValue("");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Unlock");
});
test("desktop and mobile have no serious accessibility violations or horizontal overflow", async ({
  page,
}) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const results = await new AxeBuilder({ page }).analyze();
    expect(
      results.violations.filter((v) =>
        ["critical", "serious"].includes(v.impact),
      ),
    ).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: `test-results/prism-${width}.png`,
      fullPage: true,
    });
  }
});
