async function tab(page, name) {
  await page
    .locator("#tabs, #tools")
    .getByRole("button", { name, exact: true })
    .click();
}
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const WORKSPACES = [
  "Home",
  "Intelligence",
  "Products",
  "Finance",
  "Marketing",
  "Marketing Studio",
  "Integrations",
];
let reusableCookies = [];
test.beforeEach(async ({ context }) => {
  if (reusableCookies.length) await context.addCookies(reusableCookies);
});
test.afterEach(async ({ context }) => {
  const cookies = await context.cookies();
  if (cookies.some((cookie) => cookie.name === "prism_session"))
    reusableCookies = cookies;
});

test("financial responses stay with their selected context and newest request", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await tab(page, "Financial reports");
  for (const [endpoint, button, output] of [
    ["report", "provider-report", "report-output"],
    ["financials", "profit-report", "profit-output"],
    ["costs", "cost-report", "cost-output"],
  ]) {
    let release, arrived;
    const waiting = new Promise((resolve) => {
      arrived = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/" + endpoint + "?*", async (route) => {
      arrived();
      await gate;
      await route.fulfill({ json: { marker: "old-context" } });
    });
    await page.locator("#" + button).click();
    await waiting;
    await page.locator("#month").fill("2026-01");
    await page.locator("#month").dispatchEvent("change");
    const response = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/" + endpoint,
    );
    release();
    await response;
    await expect(page.locator("#" + output)).toBeEmpty();
    await page.unroute("**/api/" + endpoint + "?*");

    let count = 0;
    const firstWaiting = new Promise((resolve) => {
      arrived = resolve;
    });
    const firstGate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/" + endpoint + "?*", async (route) => {
      const current = ++count;
      if (current === 1) {
        arrived();
        await firstGate;
      }
      await route.fulfill({
        json: { marker: current === 1 ? "older" : "newest" },
      });
    });
    await page.locator("#" + button).click();
    await firstWaiting;
    await page.locator("#" + button).click();
    await expect(page.locator("#" + output)).toContainText("newest");
    const oldResponse = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/" + endpoint,
    );
    release();
    await oldResponse;
    await expect(page.locator("#" + output)).toContainText("newest");
    await page.unroute("**/api/" + endpoint + "?*");
  }
});

test("unlock, create application and campaign, scope products and record financial data", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator(".applications summary").click();
  await page
    .getByLabel("Application name")
    .fill("Browser Product " + Date.now());
  await page.getByRole("button", { name: "Add Application" }).click();
  await expect(
    page.locator(".products").getByRole("button", { name: /Browser Product/ }),
  ).toBeVisible();
  await page.locator("#campaign-link").click();
  await page.getByRole("button", { name: "New campaign", exact: true }).click();
  await page.getByLabel("Campaign name").fill("Browser launch");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByText("Browser launch · draft")).toBeVisible();
  await page.getByRole("button", { name: "Marketing", exact: true }).click();
  await tab(page, "Content calendar");
  await page.getByRole("button", { name: "New content", exact: true }).click();
  await page
    .locator("form[data-form=content] select[name=platform]")
    .selectOption("youtube");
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
  await content.getByText("Manual publishing package").click();
  // One second of synthetic violet frames in a VP9 MP4, no external codecs.
  const portrait = await readFile(new URL("./portrait.mp4", import.meta.url));
  await content.getByLabel(/Optional vertical MP4/).setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: portrait,
  });
  const packageReady = page.waitForEvent("download");
  await content.getByText("Download ZIP").click();
  const bundle = await packageReady;
  expect(bundle.suggestedFilename()).toBe("prism-youtube.zip");
  const bytes = await readFile(await bundle.path());
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
  expect(bytes.toString()).toContain("A new perspective on your business.");
  expect(bytes.toString()).toContain("manual only");
  expect(bytes.includes(portrait)).toBe(true);
  await expect(content).toContainText("approved");
  await content.getByLabel("Next action").selectOption("scheduled");
  await content.getByLabel("Schedule (UTC)").fill("2099-12-01T12:00");
  await content.getByRole("button", { name: "Update content" }).click();
  await page.getByLabel("Reporting month").fill("2099-12");
  await expect(content).toContainText("2099-12-01 12:00 UTC");
  await page.getByLabel("Reporting month").fill("2026-12");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await tab(page, "Revenue");
  await page.getByLabel("Amount (USD)").fill("125.50");
  await page.getByLabel("Date", { exact: true }).fill("2026-12-18");
  await page.getByRole("button", { name: "Save record" }).click();
  await expect(
    page.getByRole("cell", { name: "$125.50", exact: true }),
  ).toBeVisible();
  await page
    .locator("#nav")
    .getByRole("button", { name: "Overview", exact: true })
    .click();
  await page
    .locator(".products")
    .getByRole("button", { name: /Browser Product/ })
    .click();
  await expect(
    page.getByLabel("Product", { exact: true }).first(),
  ).not.toHaveValue("");
  await tab(page, "Feedback");
  await page.getByRole("button", { name: "New feedback", exact: true }).click();
  await page
    .getByLabel("Feedback title", { exact: true })
    .fill("Urgent browser bug");
  await page
    .getByLabel("Feedback details")
    .fill("The customer cannot complete checkout.");
  await page.getByLabel("Priority", { exact: true }).selectOption("urgent");
  await page.getByRole("button", { name: "Record feedback" }).click();
  const feedback = page
    .locator(".feedback-item")
    .filter({ hasText: "Urgent browser bug" });
  await expect(feedback).toContainText("urgent");
  await page
    .locator("#nav")
    .getByRole("button", { name: "Overview", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Customer feedback needs attention: Urgent browser bug",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Products", exact: true }).click();
  await tab(page, "Feedback");
  await feedback.getByLabel("Feedback status").selectOption("resolved");
  await feedback.getByRole("button", { name: "Update feedback" }).click();
  await expect(feedback).toContainText("resolved");
  await page
    .locator("#nav")
    .getByRole("button", { name: "Overview", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Customer feedback needs attention: Urgent browser bug",
    }),
  ).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#status")).toContainText("Unlock");
});
test("desktop and mobile have no serious accessibility violations or horizontal overflow", async ({
  page,
}) => {
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  // A section fades in, and its text is too pale to pass until that ends.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const check = async (name) => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(
      violations
        .filter((v) => ["critical", "serious"].includes(v.impact))
        .map((v) => [name, v.id, v.nodes[0].target]),
    ).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      name,
    ).toBe(true);
  };
  test.setTimeout(120000);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await check(`Locked ${width}`);
    await page.screenshot({
      path: `test-results/prism-${width}.png`,
      fullPage: true,
    });
    // The locked page hides every workspace, so each one is opened too.
    await page.getByRole("button", { name: "Unlock workspace" }).click();
    await expect(page.locator("#status")).toContainText("Local records loaded");
    for (const name of WORKSPACES) {
      await page.evaluate(
        (h) => (location.hash = h),
        `page=${name.split(" ").at(-1)}`,
      );
      // Home greets the person instead of naming itself.
      await expect(page.locator("#title")).toHaveText(
        name === "Home" ? /^Good / : name,
      );
      await check(`${name} ${width}`);
    }
  }
});

test("Studio creates a script and storyboard and exports real JSON", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator("aside [data-page=Marketing]").click();
  await tab(page, "Marketing Studio");
  await page
    .getByLabel("Project title", { exact: true })
    .fill("Studio browser film");
  await page.getByRole("button", { name: "Create creative project" }).click();
  const project = page
    .locator(".creative-project")
    .filter({ hasText: "Studio browser film" });
  await expect(project).toBeVisible();
  await project
    .getByLabel("Script", { exact: true })
    .fill("A clearer business perspective.");
  await project.getByRole("button", { name: "Save script" }).click();
  await expect(page.locator("#status")).toContainText("Script saved");
  await expect(project.getByLabel("Script", { exact: true })).toHaveValue(
    "A clearer business perspective.",
  );
  await project.getByLabel("Scene title", { exact: true }).fill("Opening");
  await project
    .getByLabel("Narration", { exact: true })
    .fill("Welcome to Prism.");
  await project.getByLabel("Duration (seconds)").fill("12");
  await project.getByRole("button", { name: "Add scene" }).click();
  await expect(project).toContainText("12 seconds planned");
  const downloadPromise = page.waitForEvent("download");
  await project.getByRole("button", { name: "Export storyboard JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("prism-storyboard.json");
  const result = await page.request.post("/api/studio/export", {
    data: {
      id: await project
        .locator('form[data-form="studio/project"] input[name="id"]')
        .inputValue(),
      product: await project
        .locator('input[name="product"]')
        .first()
        .inputValue(),
    },
  });
  expect(result.ok()).toBeTruthy();
  const exported = await result.json();
  expect(exported.scenes[0].narration).toBe("Welcome to Prism.");
  expect(exported.mediaRendered).toBe(false);
  await tab(page, "Video production");
  const cut = page.locator("#cut");
  await cut.locator(".kind").selectOption("text");
  await cut.locator(".add").click();
  await expect(cut).toContainText("Saved · v1");
  await tab(page, "Brand kits");
  await tab(page, "Video production");
  await expect(cut.locator(".tracks")).toContainText("Caption");
  await expect(cut).toContainText("Saved · v1");
});

test("Intelligence saves research and experiment observations", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Intelligence", exact: true }).click();
  await tab(page, "Research & competitors");
  await page
    .getByRole("button", { name: "New research note", exact: true })
    .click();
  await page
    .getByLabel("Research title")
    .fill("Browser competitor observation");
  await page
    .getByLabel("Research findings")
    .fill("Public pricing needs further investigation.");
  await page.getByLabel("Source URL").fill("https://example.com/pricing");
  await page.getByRole("button", { name: "Save research note" }).click();
  await expect(
    page.getByRole("heading", { name: "Browser competitor observation" }),
  ).toBeVisible();
  await tab(page, "Growth experiments");
  await page
    .getByRole("button", { name: "New experiment", exact: true })
    .click();
  await page.getByLabel("Experiment title").fill("Browser positioning test");
  await page
    .getByLabel("Hypothesis", { exact: true })
    .fill("Clearer copy improves signups.");
  await page.getByLabel("Success metric").fill("Signup conversion");
  await page.getByRole("button", { name: "Create experiment" }).click();
  const experiment = page
    .locator(".growth-experiment")
    .filter({ hasText: "Browser positioning test" });
  await expect(experiment).toBeVisible();
  await experiment
    .getByLabel("Experiment status", { exact: true })
    .selectOption("completed");
  await experiment
    .getByLabel("Results", { exact: true })
    .fill("Observed no change; no significance claim.");
  await experiment
    .getByRole("button", { name: "Save experiment results" })
    .click();
  await expect(experiment.getByText("Current status: completed")).toBeVisible();
});

test("global keyboard search navigates scoped records and comparison preserves unavailable data", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Search Prism" }),
  ).toBeVisible();
  await page.getByLabel("Search records").fill("Studio browser film");
  await page
    .getByRole("button", { name: /Studio browser film · Creative project/ })
    .click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Studio browser film" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Intelligence", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Product comparison" }),
  ).toBeVisible();
  const table = page.getByRole("table", {
    name: "Monthly financial comparison",
  });
  await expect(table).toContainText("Unavailable");
  await page.getByRole("button", { name: "Search Prism" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
});

test("recurring expense posts exactly once and appears in recorded costs", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await tab(page, "Recurring expenses");
  const form = page.locator('form[data-form="costs/recurring"]');
  await form
    .getByLabel("Recurring expense name")
    .fill("Browser recurring hosting");
  await form.getByLabel("Monthly amount (USD cents)").fill("500");
  await form.getByLabel("First month").fill("2026-12");
  await form.getByRole("button", { name: "Create recurring expense" }).click();
  const item = page
    .locator(".recurring-item")
    .filter({ hasText: "Browser recurring hosting" });
  await expect(item).toBeVisible();
  const product = await item
    .locator('form[data-form="costs/post"] input[name="product"]')
    .inputValue();
  await item.getByLabel("Posting month").fill("2026-12");
  const posted = page.waitForResponse((r) =>
    r.url().endsWith("/api/costs/post"),
  );
  await item.getByRole("button", { name: "Post monthly expense" }).click();
  expect((await posted).ok()).toBeTruthy();
  await expect(page.locator("#status")).toContainText("Changes saved");
  const first = await page.request.get(
    "/api/costs?month=2026-12&product=" + product,
  );
  expect((await first.json()).total).toBe(500);
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/costs/post"),
  );
  await item.getByRole("button", { name: "Post monthly expense" }).click();
  expect((await (await response).json()).duplicate).toBe(true);
  const after = await page.request.get(
    "/api/costs?month=2026-12&product=" + product,
  );
  expect((await after.json()).total).toBe(500);
  await item.getByText("Automatic posting", { exact: true }).click();
  await item.getByRole("checkbox").check();
  await item.getByRole("button", { name: "Enable automatic posting" }).click();
  await expect(item).toContainText("Automatic · next due");
  await item.getByRole("button", { name: "Stop automatic posting" }).click();
  await expect(
    item.getByText("Automatic posting", { exact: true }),
  ).toBeVisible();
});

test("retired assistant exposes neither records nor write endpoints", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await expect(
    page.locator("#ai-panel,#open-ai,[data-page='Prism AI']"),
  ).toHaveCount(0);
  const state = await page.request.get("/api/state");
  expect(state.ok()).toBeTruthy();
  expect(await state.json()).not.toHaveProperty("ai");
  for (const action of ["conversation", "note", "ask"])
    expect(
      (
        await page.request.post("/api/ai/" + action, {
          data: { title: "Retired" },
        })
      ).status(),
    ).toBe(404);
});

test("product development snapshot renders sampled workflow health and source links", async ({
  page,
}) => {
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const state = await response.json();
    state.development = [
      {
        product: "relish",
        repository: "owner/repo",
        synced: "2026-12-18T12:00:00Z",
        snapshot: {
          health: "attention",
          coverage: "Recent public samples only.",
          pulls: [
            {
              id: "1",
              title: "Review launch change",
              url: "https://github.com/owner/repo/pull/1",
              state: "open",
              draft: true,
            },
          ],
          issues: [],
          workflows: [
            {
              id: "2",
              title: "Release checks",
              url: "https://github.com/owner/repo/actions/runs/2",
              status: "completed",
              conclusion: "failure",
            },
          ],
        },
      },
    ];
    await route.fulfill({ response, json: state });
  });
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Products", exact: true }).click();
  await tab(page, "Development");
  await expect(
    page.getByRole("heading", { name: "Product development · owner/repo" }),
  ).toBeVisible();
  await expect(page.getByText(/Workflow health: attention/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Review launch change" }),
  ).toHaveAttribute("href", "https://github.com/owner/repo/pull/1");
  await expect(
    page.getByRole("link", { name: "Release checks" }),
  ).toBeVisible();
  await page
    .getByLabel("Product", { exact: true })
    .first()
    .selectOption("votic");
  await expect(
    page.getByRole("heading", { name: "Product development · owner/repo" }),
  ).toHaveCount(0);
});

test("Studio uploads a validated image and downloads a real export", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator("aside [data-page=Marketing]").click();
  await tab(page, "Marketing Studio");
  await tab(page, "Asset library");
  const buffer = await sharp({
    create: { width: 20, height: 10, channels: 3, background: "#216857" },
  })
    .png()
    .toBuffer();
  await page.getByLabel("Asset name").fill("Browser image asset");
  await page
    .getByLabel("Image file")
    .setInputFiles({ name: "asset.png", mimeType: "image/png", buffer });
  await page.getByRole("button", { name: "Upload image" }).click();
  const asset = page
    .locator(".asset-item")
    .filter({ hasText: "Browser image asset" });
  await expect(asset).toBeVisible();
  await expect(asset.getByRole("img")).toHaveJSProperty("naturalWidth", 20);
  const download = page.waitForEvent("download");
  await asset.getByRole("link", { name: "Download sanitized image" }).click();
  expect((await download).suggestedFilename()).toBe("prism-asset.webp");
  await page.getByLabel("Search assets").fill("no matching asset");
  await expect(asset).not.toBeVisible();
});

test("workspace settings persist and notification history includes resolved feedback", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Saved theme", { exact: true }).selectOption("dark");
  await page.getByLabel("Show Home marketing summary").uncheck();
  await page.getByRole("button", { name: "Save workspace settings" }).click();
  await expect(page.locator("#settings-status")).toContainText("saved");
  await page.getByText("Session security", { exact: true }).click();
  await page.getByRole("button", { name: "Sign out other sessions" }).click();
  await expect(page.locator("#settings-status")).toHaveText(
    /Other sessions signed out|No other active sessions/,
  );
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(page.locator("body")).toHaveClass(/dark/);
  await expect(
    page.getByRole("heading", { name: "Marketing workspace" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Revenue performance" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Notification history" }),
  ).toBeVisible();
  await expect(page.locator("#notification-history")).toContainText(
    "Urgent browser bug",
  );
  await expect(page.locator("#notification-history")).toContainText("Resolved");
  await page.getByRole("button", { name: "Close notifications" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Saved theme", { exact: true })).toHaveValue(
    "dark",
  );
  await page.getByLabel("Saved theme", { exact: true }).selectOption("system");
  await page.getByLabel("Show Home marketing summary").check();
  await page.getByRole("button", { name: "Save workspace settings" }).click();
  await expect(page.locator("#settings-status")).toContainText("saved");
  await page.getByRole("button", { name: "Close settings" }).click();
});

test("shared invoice allocation persists and conserves the original expense", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await tab(page, "Operating costs");
  const usage = page.locator('form[data-form="costs/usage"]');
  await usage.getByLabel("Supplier").fill("Shared hosting provider");
  await usage.getByLabel("Recorded cost (USD cents)").fill("101");
  await usage.getByLabel("Invoice reference").fill("Browser shared invoice");
  await usage.getByLabel("Cost date").fill("2026-12-18");
  await usage.getByRole("button", { name: "Record usage cost" }).click();
  await tab(page, "Shared allocation");
  const invoice = page
    .locator(".shared-cost")
    .filter({ hasText: "Browser shared invoice" });
  await expect(invoice).toBeVisible();
  await invoice.getByLabel("Relish allocation (%)", { exact: true }).fill("50");
  await invoice.getByLabel("Votic allocation (%)", { exact: true }).fill("50");
  const saved = page.waitForResponse((r) =>
    r.url().endsWith("/api/costs/allocate"),
  );
  await invoice.getByRole("button", { name: "Save allocation" }).click();
  expect((await saved).ok()).toBeTruthy();
  const relish = await page.request.get(
    "/api/costs?month=2026-12&product=relish",
  );
  const votic = await page.request.get(
    "/api/costs?month=2026-12&product=votic",
  );
  expect((await relish.json()).allocatedSharedCosts).toBe(51);
  expect((await votic.json()).allocatedSharedCosts).toBe(50);
});

test("revenue chart accepts custom ranges and reports unavailable periods honestly", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator(".chart-options summary").click();
  await page
    .getByLabel("Chart date range", { exact: true })
    .selectOption("custom");
  await page.getByLabel("Chart start", { exact: true }).fill("2026-12-18");
  await page.getByLabel("Chart end", { exact: true }).fill("2026-12-18");
  await page.getByRole("button", { name: "Apply chart range" }).click();
  await page.locator(".chart-data summary").click();
  await expect(page.locator("#revenue-range-total")).toContainText("$125.50");
  await page.locator(".chart-options summary").click();
  await page
    .getByLabel("Chart granularity", { exact: true })
    .selectOption("annual");
  await page.getByLabel("Chart start", { exact: true }).fill("2098-01-01");
  await page.getByLabel("Chart end", { exact: true }).fill("2098-12-31");
  await page.getByRole("button", { name: "Apply chart range" }).click();
  await page.locator(".chart-data summary").click();
  await expect(page.locator("#revenue-range-total")).toContainText(
    "Unavailable",
  );
  await expect(
    page.getByRole("heading", { name: "Applications" }),
  ).toBeVisible();
});

test("subscription cards show partial observed counts and unavailable unobserved products", async ({
  page,
}) => {
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const state = await response.json();
    state.subscriptions = {
      asOf: "2026-12-18T12:00:00Z",
      coverage: "Observed production records only; not reconciled.",
      products: state.products.map((p) => ({
        product: p.id,
        observed: p.id === "relish" ? 3 : 0,
        paying: p.id === "relish" ? 2 : null,
        trials: p.id === "relish" ? 1 : null,
        cancelling: 0,
        expired: 0,
        billingIssues: 0,
      })),
    };
    await route.fulfill({ response, json: state });
  });
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await expect(
    page
      .locator(".card")
      .filter({ hasText: "Paying subscriptions" })
      .locator("strong"),
  ).toHaveText("2");
  await page.getByRole("button", { name: "Products", exact: true }).click();
  await tab(page, "Subscriptions");
  await expect(
    page.getByRole("table", {
      name: "Observed subscription lifecycle by product",
    }),
  ).toContainText("Unavailable");
  await page
    .getByLabel("Product", { exact: true })
    .first()
    .selectOption("votic");
  await expect(
    page
      .locator(".card")
      .filter({ hasText: "Paying subscriptions" })
      .locator("strong"),
  ).toHaveText("Unavailable");
});

test("email preparation records consent and creates a template-based draft without sending", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Marketing", exact: true }).click();
  await tab(page, "Audience");
  const panel = page.locator("[data-insight]:visible");
  await panel.getByRole("button", { name: "Add a contact" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Email address").fill("browser@example.com");
  await add.getByLabel("Tags").fill("beta");
  await add.getByRole("button", { name: "Add contact" }).click();
  const contact = panel
    .locator(".people > li")
    .filter({ hasText: "browser@example.com" });
  await expect(contact).toContainText("Pending consent");
  await contact.getByRole("button", { name: "Record consent" }).click();
  const change = page.getByRole("dialog", { name: /browser@example.com/ });
  await change.getByLabel("New consent").selectOption("subscribed");
  // Subscribed needs evidence, and the reason appears in the dialog.
  await change.getByRole("button", { name: "Record consent" }).click();
  await expect(change.getByRole("alert")).toBeVisible();
  await change.getByLabel("Where it is recorded").fill("Test permission form");
  await change.getByRole("button", { name: "Record consent" }).click();
  await expect(contact).toContainText("Can be emailed");
  await contact.getByText("Consent: Test permission form").click();
  await expect(contact.locator("ol li")).toHaveCount(2);
  await tab(page, "Email marketing");
  await page.getByRole("button", { name: "New template", exact: true }).click();
  await page.getByLabel("Email template name").fill("Browser welcome template");
  await page.getByLabel("Email subject").fill("Browser welcome subject");
  await page.getByLabel("Email template body").fill("Welcome to our product.");
  await page.getByRole("button", { name: "Save email template" }).click();
  const template = page
    .locator(".email-template")
    .filter({ hasText: "Browser welcome template" });
  await expect(template).toBeVisible();
  await template.getByRole("button", { name: "Create email draft" }).click();
  await tab(page, "Content calendar");
  await expect(
    page
      .locator(".content-item")
      .filter({ hasText: "Browser welcome subject" }),
  ).toContainText("draft");
  await tab(page, "Email marketing");
  const card = page
    .locator(".email-template")
    .filter({ hasText: "Browser welcome template" });
  await card.getByRole("button", { name: "Edit template" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit template" });
  await dialog
    .getByLabel("Email template body")
    .fill("Hi {{name}}\n<img src=x>");
  await dialog.getByText("Preview email").click();
  await dialog.getByLabel("Sample name").fill("Private Example");
  await expect(dialog.locator(".email-proof")).toContainText(
    "Hi Private Example",
  );
  await expect(dialog.locator(".email-proof img")).toHaveCount(0);
  await dialog.getByLabel("Preview format").selectOption("HTML source");
  await expect(dialog.locator(".email-proof")).toContainText(
    "&lt;img src=x&gt;",
  );
  const sent = page.waitForRequest((r) =>
    r.url().endsWith("/api/audience/edit"),
  );
  await dialog.getByRole("button", { name: "Update template" }).click();
  expect((await sent).postData()).not.toContain("Private Example");
  await expect(card.locator("p.content-copy").first()).toContainText(
    "Hi {{name}}",
  );
});

test("campaign images attach and content edits expose prior revisions", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.getByRole("button", { name: "Marketing", exact: true }).click();
  await tab(page, "Campaigns");
  const campaign = page
    .locator(".campaign-asset")
    .filter({ hasText: "Browser launch" });
  await campaign
    .getByLabel("Campaign image", { exact: true })
    .selectOption({ label: "Browser image asset" });
  await campaign.getByRole("button", { name: "Attach image" }).click();
  await expect(campaign.locator("li")).toContainText("Browser image asset");
  await tab(page, "Content calendar");
  const content = page
    .locator(".content-item")
    .filter({ hasText: "Browser welcome subject" });
  await content
    .getByText("Edit content and revisions", { exact: true })
    .click();
  await content
    .getByLabel("Edit content body", { exact: true })
    .fill("Edited welcome message.");
  await content.getByRole("button", { name: "Save content edit" }).click();
  await expect(content.locator("p.content-copy")).toHaveText(
    "Edited welcome message.",
  );
  await content
    .getByText("Edit content and revisions", { exact: true })
    .click();
  await content.getByRole("button", { name: /View revision/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Saved content revision" }),
  ).toBeVisible();
  await expect(page.locator("#revision-output")).toContainText(
    "Welcome to our product.",
  );
  await page.getByRole("button", { name: "Close revision" }).click();
});
test("Studio reorders storyboard scenes persistently", async ({ page }) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator("aside [data-page=Marketing]").click();
  await tab(page, "Marketing Studio");
  const project = page
    .locator(".creative-project")
    .filter({ hasText: "Studio browser film" });
  await project.getByLabel("Scene title", { exact: true }).fill("Outro scene");
  await project
    .getByLabel("Narration", { exact: true })
    .fill("See you next time.");
  await project.getByLabel("Duration (seconds)").fill("5");
  await project.getByRole("button", { name: "Add scene" }).click();
  await expect(project.locator(".story-scene")).toHaveCount(2);
  const outro = project
    .locator(".story-scene")
    .filter({ hasText: "Outro scene" });
  await outro.getByRole("button", { name: "Move scene up" }).click();
  await expect(
    project.locator(".story-scene").first().locator("strong"),
  ).toHaveText("Outro scene");
});

test("a wrong cost is removed and entered again, and the cards follow Profitability", async ({
  page,
}, info) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  const month = "2031-03";
  const send = async (path, data) => {
    const response = await page.request.post("/api/" + path, {
      data,
      headers: { origin: new URL(page.url()).origin },
    });
    expect(response.ok(), path).toBeTruthy();
  };
  const product = await page
    .locator("#product option")
    .nth(1)
    .getAttribute("value");
  await send("action/record-add", {
    product,
    type: "revenue:subscription",
    amount: "100",
    currency: "USD",
    date: month + "-05",
  });
  const invoice = (cents) => ({
    product,
    category: "hosting",
    supplier: "Browser host",
    cents,
    units: null,
    reference: "Wrong invoice",
    date: month + "-06",
  });
  await send("costs/usage", invoice(4000));
  await page.reload();
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  await page.locator("#month").evaluate((input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("change"));
  }, month);
  await page.selectOption("#product", product);
  const profit = page
    .locator(".card")
    .filter({ hasText: "Net profit" })
    .locator("strong");
  await expect(profit).toHaveText("$60");
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  await tab(page, "Records & imports");
  const row = page.getByRole("row").filter({ hasText: "Wrong invoice" });
  await page.getByRole("heading", { name: "Usage costs this month" }).click();
  await page.screenshot({
    path: info.outputPath("records.png"),
    fullPage: true,
  });
  await row.getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Browser host · Wrong invoice · $40");
  await dialog.getByRole("checkbox").check();
  await page.screenshot({ path: info.outputPath("confirm.png") });
  await dialog.getByRole("button", { name: "Remove cost" }).click();
  await expect(row).toHaveCount(0);
  await page.locator('aside [data-page="Home"]').click();
  await expect(profit).toHaveText("$100");
  await send("costs/usage", invoice(400));
});

test("figures that arrive late leave a form being filled in alone", async ({
  page,
}) => {
  await page.goto("/");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  expect(
    (await page.request.get("/api/performance?month=2026-99")).ok(),
  ).toBeFalsy();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/performance?month=2032-04", async (route) => {
    await held;
    await route.continue();
  });
  const choose_month = () =>
    page.locator("#month").evaluate((input) => {
      input.value = "2032-04";
      input.dispatchEvent(new Event("change"));
    });
  await choose_month();
  const revenue = page
    .locator(".card")
    .filter({ hasText: "Monthly revenue" })
    .locator("strong");
  await expect(revenue).toHaveText("Loading…");
  await page.locator(".applications summary").click();
  await page.getByLabel("Application name").fill("Half typed");
  release();
  await expect(revenue).toHaveText("Unavailable");
  await expect(page.getByLabel("Application name")).toHaveValue("Half typed");
});

test("figures that cannot be loaded are never shown as no revenue", async ({
  page,
}) => {
  await page.goto("/#page=Finance&section=Revenue&month=2034-03");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  const form = page.locator('[data-form="entries"]');
  await form.getByLabel("Amount (USD)").fill("70");
  await form.getByLabel("Date").fill("2034-03-05");
  await form.getByRole("button", { name: "Save record" }).click();
  await expect(page.locator("#status")).toContainText("Changes saved");
  await page.route("**/api/performance?*", (route) =>
    route.fulfill({ status: 500, json: { error: "Figures unavailable" } }),
  );
  const range = page.locator("#revenue-range-total");
  const plot = page.locator(".plot");
  // Sales already loaded still answer for a month whose own figures fail.
  await page.locator('aside [data-page="Home"]').click();
  await page.locator("#month").evaluate((input) => {
    input.value = "2034-04";
    input.dispatchEvent(new Event("change"));
  });
  await expect(page.locator("#status")).toContainText("Unable to save or load");
  await expect(range).toContainText("Previous 2034-03");
  await expect(range).toContainText("$70");
  const profit = page.locator(".card").filter({ hasText: "Net profit" });
  await expect(profit).toContainText("Unavailable");
  await expect(profit).not.toContainText("Needs recorded revenue");
  // Nothing was loaded at all, so nothing is claimed.
  await page.reload();
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Unable to save or load");
  await expect(range).toContainText("Unavailable · Previous");
  await expect(plot).toContainText("Unavailable");
  await expect(plot).not.toContainText("No recorded revenue");
});

test("figures requested before a save never replace the saved ones", async ({
  page,
}) => {
  await page.goto("/#page=Finance&section=Revenue&month=2033-06");
  page.on("dialog", (d) => d.accept("browser-test-token-for-regression"));
  await page.getByRole("button", { name: "Unlock workspace" }).click();
  await expect(page.locator("#status")).toContainText("Local records loaded");
  let release, answered;
  const held = new Promise((resolve) => (release = resolve));
  const older = new Promise((resolve) => (answered = resolve));
  let requests = 0;
  await page.route("**/api/performance?month=2033-07", async (route) => {
    if (++requests > 1) return route.continue();
    // Read before the save, delivered after it.
    const response = await route.fetch();
    answered();
    await held;
    await route.fulfill({ response });
  });
  await page.locator("#month").evaluate((input) => {
    input.value = "2033-07";
    input.dispatchEvent(new Event("change"));
  });
  await older;
  const form = page.locator('[data-form="entries"]');
  await form.getByLabel("Amount (USD)").fill("40");
  await form.getByLabel("Date").fill("2033-07-05");
  await form.getByRole("button", { name: "Save record" }).click();
  await expect(page.locator("#status")).toContainText("Changes saved");
  const revenue = page
    .locator(".card")
    .filter({ hasText: "Monthly revenue" })
    .locator("strong");
  await expect(revenue).toHaveText("$40");
  const late = page.waitForResponse("**/api/performance?month=2033-07");
  release();
  await (await late).finished();
  // Let the page act on the late answer before checking that nothing changed.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 250)));
  await expect(revenue).toHaveText("$40");
});
