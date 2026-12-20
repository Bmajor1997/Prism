import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
test("financial comparisons download scoped cents and reject missing records as forecast inputs", async ({
  page,
}) => {
  await page.goto(
    "/#page=Finance&section=Financial+reports&product=relish&month=2023-12",
  );
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.click("#login");
  await page.click("#statement");
  await expect(page.locator("#statement-result tbody tr")).toHaveCount(12);
  for (const format of ["json", "csv"]) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#statement-result ." + format),
    ]);
    const text = await readFile(await download.path(), "utf8");
    expect(download.suggestedFilename()).toBe("prism-relish-2023-12." + format);
    if (format === "json") {
      const result = JSON.parse(text);
      expect(result.product).toBe("relish");
      expect(result.forecast.manualRevenueEstimate).toBeNull();
    } else {
      expect(text.split("\r\n")).toHaveLength(13);
      expect(text).toContain("2023-12,,,");
    }
  }
  await page.selectOption("#product", "votic");
  await expect(page.locator("#statement-result button")).toHaveCount(0);
});
