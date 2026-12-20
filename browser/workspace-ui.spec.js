import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { demo } from "./fixture.js";
test("dashboard scope, command palette, rail, mobile navigation and themes", async ({
  page,
}, info) => {
  await page.clock.setFixedTime(new Date("2026-06-30T19:00:00Z"));
  await page.route("**/api/state", (r) => r.fulfill({ json: demo() }));
  await page.goto("/");
  await page.click("#login");
  await expect(page.locator(".card strong")).toHaveText([
    "1,248",
    "$8,420",
    "$74,680",
    "$6,830",
  ]);
  await expect(page.locator(".card").first().locator("svg")).toHaveCount(0);
  await expect(page.locator(".activity h4").first()).toHaveText(
    "Crash rate increased",
  );
  await expect(page.locator(".plot circle")).toHaveCount(30);
  await expect(page.locator("#period-label")).toHaveText("This month");
  await expect(page.locator(".card").nth(1)).toContainText("+18.2%");
  await expect(page.locator(".products button").first()).toContainText(
    "$4,120",
  );
  await expect(page.locator(".plot > text")).toHaveCount(10);
  await page
    .locator("#subtitle")
    .evaluate((el) => (el.textContent = "Demo data · " + el.textContent));
  for (const [width, height] of [
    [1188, 796],
    [1920, 1080],
    [1440, 900],
    [768, 1024],
    [390, 844],
    [360, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBeTruthy();
    if (width === 1188) {
      const bounds = await page.locator(".products").boundingBox();
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      const chart = await page.locator(".chart").boundingBox();
      const row = await page.locator(".performance").boundingBox();
      expect(chart.width / row.width).toBeGreaterThan(0.64);
      expect(chart.width / row.width).toBeLessThan(0.7);
    }
    await page.screenshot({
      animations: "disabled",
      path: info.outputPath("demo-" + width + ".png"),
    });
    if (width === 1440) {
      await page.click("#theme");
      await page.screenshot({
        animations: "disabled",
        path: info.outputPath("demo-light.png"),
      });
      const light = await new AxeBuilder({ page }).analyze();
      expect(
        light.violations
          .filter((v) => ["critical", "serious"].includes(v.impact))
          .map((v) => [v.id, v.nodes[0].target]),
      ).toEqual([]);
      await page.click("#theme");
    }
    if (width === 1440 || width === 390) {
      const results = await new AxeBuilder({ page }).analyze();
      expect(
        results.violations
          .filter((v) => ["serious", "critical"].includes(v.impact))
          .map((v) => [v.id, v.nodes[0].target]),
      ).toEqual([]);
    }
  }
  await page.click("#bottom [data-page=More]");
  await page.click("#apps [data-app=votic]");
  await expect(page.locator("#product")).toHaveValue("votic");
  await expect(page.locator(".card strong").nth(1)).toHaveText("$2,860");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click("#theme");
  await expect(page.locator("body")).not.toHaveClass(/dark/);
  await page.click("#rail");
  await expect(page.locator("aside")).toHaveCSS("width", "74px");
  await page.keyboard.press("Control+k");
  await page.fill("#search-query", "Integrations");
  await page.getByText("Go to Integrations").click();
  await page.getByText("Manage Firebase").click();
  await expect(
    page.locator('form[data-form="integrations/firebase"] select'),
  ).toHaveValue("votic");
});
test("empty state and failed unlock never present sample financial values", async ({
  page,
}) => {
  await page.route("**/api/state", (r) => r.fulfill({ status: 401 }));
  await page.route("**/api/session", (r) => r.fulfill({ status: 401 }));
  page.on("dialog", (d) => d.dismiss());
  await page.goto("/");
  await page.click("#login");
  await expect(page.locator("#status")).toContainText("Unable");
  await expect(page.locator(".card strong")).toHaveText(
    Array(4).fill("Unavailable"),
  );
  await expect(page.locator(".plot circle")).toHaveCount(0);
});

for (const hosted of [false, true])
  test(`expired ${hosted ? "hosted" : "local"} session returns to sign-in and clears previous records`, async ({
    page,
  }) => {
    let expired = false;
    await page.route("**/api/config", (r) => r.fulfill({ json: { hosted } }));
    await page.route("**/api/state", (r) =>
      r.fulfill(expired ? { status: 401 } : { json: demo() }),
    );
    await page.route("**/api/settings", (r) => r.fulfill({ status: 401 }));
    await page.goto("/");
    if (!hosted) await page.click("#login");
    await expect(page.locator("#login")).toBeHidden();
    await expect(page.locator("#apps")).toContainText("Relish");
    await page.click("#open-settings");
    expired = true;
    await page.getByRole("button", { name: "Save workspace settings" }).click();
    await expect(page.locator(hosted ? "#account" : "#login")).toBeVisible();
    await expect(page.locator("#apps")).toBeEmpty();
    await expect(page.locator(".card strong")).toHaveText(
      Array(4).fill("Unavailable"),
    );
    if (!hosted) {
      expired = false;
      await page.click("#login");
      await expect(page.locator("#apps")).toContainText("Votic");
    }
  });
