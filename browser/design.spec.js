import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import sharp from "sharp";
import { serve, workspace } from "./fixture.js";

test.use({ locale: "en-US", timezoneId: "UTC", reducedMotion: "reduce" });
const sizes = [
  [1440, 900],
  [390, 844],
  [768, 1024],
  [360, 800],
  [430, 932],
  [1024, 768],
  [1188, 796],
  [1920, 1080],
  [2560, 1440],
  [3440, 1440],
];
async function open(page, state, hash = "") {
  await page.clock.setFixedTime(new Date("2026-06-30T19:00:00Z"));
  await serve(page, () => state);
  await page.goto("/" + hash);
  await page.click("#login");
  await expect(page.locator("#login")).toBeHidden();
}
// Compare broad layout and palette independently of local font rasterization.
async function compareLayout(file, data) {
  const pixels = (source) =>
    sharp(source).resize(96).blur(1).removeAlpha().raw().toBuffer();
  const [actual, baseline] = await Promise.all([
    pixels(data),
    pixels("screens/completion/after/" + file),
  ]);
  expect(actual.length).toBe(baseline.length);
  const difference = actual.reduce(
    (sum, value, i) => sum + Math.abs(value - baseline[i]),
    0,
  );
  expect.soft(difference / actual.length, file).toBeLessThan(3);
}
async function audit(page) {
  const result = await new AxeBuilder({ page }).analyze();
  expect
    .soft(
      result.violations
        .filter((v) => ["critical", "serious"].includes(v.impact))
        .map((v) => [v.id, v.nodes[0].target]),
    )
    .toEqual([]);
}
for (const theme of ["dark", "light"])
  test("workspace gallery " + theme, async ({ page }, info) => {
    test.setTimeout(300000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (value) => localStorage.setItem("prism-theme", value),
      theme,
    );
    await page.clock.setFixedTime(new Date("2026-06-30T19:00:00Z"));
    await serve(page, () => workspace(theme));
    await page.goto("/");
    async function shots(name) {
      for (const [width, height] of sizes.slice(
        0,
        process.env.PRISM_MATRIX ? 10 : 3,
      )) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        expect
          .soft(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            name + " " + width,
          )
          .toBeTruthy();
        const data = await page.screenshot({ animations: "disabled" });
        const file = theme + "-" + name + "-" + width + ".webp";
        if (["HQ", "Home"].includes(name) && [1440, 390, 768].includes(width))
          await compareLayout(file, data);
        await sharp(data).webp({ quality: 84 }).toFile(info.outputPath(file));
      }
    }
    await shots("Unlock");
    await page.click("#login");
    await expect(page.locator("#login")).toBeHidden();
    for (const name of [
      "Home",
      "Marketing",
      "Studio",
      "Products",
      "Intelligence",
      "Finance",
      "Integrations",
      "Notifications",
      "Settings",
      "HQ",
    ]) {
      await page.setViewportSize({ width: 1440, height: 900 });
      const selector =
        {
          Studio: '#tabs button:text-is("Marketing Studio")',
          HQ: "#apps [data-app=relish]",
          Notifications: "#open-notifications",
          Settings: "#open-settings",
        }[name] || 'aside [data-page="' + name + '"]';
      await page.locator(selector).click();
      await page.mouse.move(1, 1);
      if (["HQ", "Settings", "Studio"].includes(name)) await audit(page);
      await shots(name.replace(" ", ""));
      if (["Notifications", "Settings"].includes(name))
        await page.keyboard.press("Escape");
    }
    expect(errors).toEqual([]);
  });
test("deep link, history, scoped feedback and keyboard chart", async ({
  page,
}) => {
  await open(
    page,
    workspace(),
    "#page=Products&section=Feedback&product=relish&month=2026-06",
  );
  await expect(page.locator("#crumb")).toContainText("Relish / Feedback");
  await page.getByPlaceholder("Search feedback").fill("missing");
  await expect(page.getByText("No matching feedback.")).toBeVisible();
  await page.locator("#tabs").getByText("Product health").click();
  await expect(page.locator(".signals:visible")).toContainText("Stack traces");
  await page.goBack();
  await expect(page.locator(".feedback-item")).toBeVisible();
  await page.goForward();
  await expect(page.locator(".signals:visible")).toBeVisible();
  await page.locator("#tabs").getByText("Overview").click();
  await page.locator(".plot circle").first().focus();
  await expect(page.locator(".chart-tip")).toContainText("2026-06-01");
  await page.locator(".summary-grid [data-section=Marketing]").click();
  await page.locator(".split [data-section=Campaigns]").click();
  await expect(page.locator(".campaign-grid")).not.toContainText(
    "Customer onboarding",
  );
  await page.getByText("Board view").click();
  await expect(page.locator(".campaign-grid h4")).toHaveCount(3);
  await page.getByRole("button", { name: "New campaign" }).click();
  await expect(
    page.locator("dialog[open] select[name=product] option"),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "New campaign" }),
  ).toBeFocused();
});
test("workspace states and large collections", async ({ page }, info) => {
  const state = workspace();
  state.products = [];
  state.entries = [];
  state.subscriptions.products = [];
  state.notifications = [];
  state.campaigns = [];
  await open(page, state);
  await expect(page.locator(".products")).toContainText("No applications");
  await page.screenshot({ path: info.outputPath("empty.png") });
  state.products = Array.from({ length: 100 }, (_, i) => ({
    id: "p" + i,
    name: "Product " + i,
  }));
  await page.reload();
  await page.click("#login");
  await expect(page.locator(".products button")).toHaveCount(100);
  await page.locator(".products button").last().click();
  await expect(page.locator("#title")).toContainText("Product 99");
  await page.locator("#tabs").getByText("Analytics").click();
  await page.screenshot({ path: info.outputPath("disconnected.png") });
  await page.route("**/api/state", (r) => r.fulfill({ status: 403 }));
  await page.locator("#open-settings").click();
  await page.route("**/api/settings", (r) => r.fulfill({ status: 403 }));
  await page.getByText("Save workspace settings").click();
  await expect(page.locator("#settings-status")).toContainText("permission");
  await page.screenshot({ path: info.outputPath("permission.png") });
});
test("pending and failed unlock", async ({ page }, info) => {
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/state", async (r) => {
    await wait;
    await r.fulfill({ status: 401 });
  });
  await page.route("**/api/session", (r) => r.fulfill({ status: 401 }));
  await page.goto("/");
  await page.click("#login");
  await expect(page.locator("#loading")).toBeVisible();
  await page.screenshot({ path: info.outputPath("loading.png") });
  release();
  await expect(page.locator("#status")).toContainText("Unable");
  await page.screenshot({ path: info.outputPath("error.png") });
});

test("feedback inbox combines search, status and priority in either order", async ({
  page,
}) => {
  const state = workspace();
  state.feedback.push({
    ...state.feedback[0],
    id: "closed",
    title: "Archived keyboard issue",
    priority: "urgent",
    status: "resolved",
  });
  await open(page, state, "#page=Products&section=Feedback&product=relish");
  const inbox = page.locator("#feedback-filter");
  const visible = page.locator(".feedback-item:visible h4");
  await inbox.selectOption("open");
  await page.getByPlaceholder("Search feedback").fill("keyboard");
  await expect(visible).toHaveText(["Keyboard shortcuts"]);
  await page.getByLabel("Filter feedback by priorities").selectOption("urgent");
  await expect(visible).toHaveCount(0);
  await inbox.selectOption("all");
  await expect(visible).toHaveText(["Archived keyboard issue"]);
  await page.getByPlaceholder("Search feedback").fill("missing");
  await inbox.selectOption("resolved");
  await expect(page.getByText("No matching feedback.")).toBeVisible();
});

test("legacy Studio links become scoped Marketing links with working history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(
    page,
    workspace(),
    "#page=Studio&section=Asset+library&product=relish&month=2025-12",
  );
  await expect(page).toHaveURL(
    /page=Marketing&section=Marketing\+Studio&tool=Asset\+library/,
  );
  await expect(page.locator("#tools [aria-pressed=true]")).toHaveText(
    "Asset library",
  );
  await expect(page.locator("[data-page=Studio]")).toHaveCount(0);
  await page.locator("#tabs").getByText("Campaigns").click();
  await page.goBack();
  await expect(page.locator("#tools [aria-pressed=true]")).toHaveText(
    "Asset library",
  );
  await expect(page.locator("#product")).toHaveValue("relish");
  await expect(page.locator("#month")).toHaveValue("2025-12");
  await page.goForward();
  await expect(page.locator("#tabs [aria-pressed=true]")).toHaveText(
    "Campaigns",
  );
});

test("account discovery controls keep credential fields out of refreshed state", async ({
  page,
}, info) => {
  const state = workspace();
  state.directory = {
    enabled: true,
    providers: [
      { id: "github", name: "GitHub", permission: "Read-only metadata" },
    ],
    accounts: [],
  };
  const sent = [];
  await page.route("**/api/provider-account", (r) => {
    const data = r.request().postDataJSON();
    sent.push(data);
    if (data.action === "connect")
      state.directory.accounts.push({
        provider: "github",
        id: "test",
        revision: 1,
        label: data.label,
        resources: [],
        mappings: [],
        minutes: 60,
        due: Date.now(),
        remaining: null,
      });
    if (data.action === "disconnect") state.directory.accounts = [];
    return r.fulfill({ json: { id: "test" } });
  });
  await open(page, state, "#page=Integrations&section=Accounts");
  await page.getByText("Connect account", { exact: true }).click();
  await page.getByLabel("Account label").fill("Engineering");
  await page.getByLabel("API credential").fill("test-only-directory-token");
  await page.getByText("Save and discover").click();
  await expect(page.locator(".registry")).toContainText("Queued");
  expect(sent[0].provider).toBe("github");
  await expect(page.getByLabel("API credential").first()).toHaveValue("");
  await page.screenshot({ path: info.outputPath("accounts.png") });
  await page.getByText("Manage access", { exact: true }).click();
  await page.getByLabel("Confirm removal").check();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.locator(".registry")).toContainText("No saved accounts");
});
test("feedback inbox resets pagination after narrowing results", async ({
  page,
}) => {
  const state = workspace();
  state.feedback = Array.from({ length: 26 }, (_, i) => ({
    ...state.feedback[0],
    id: "item" + i,
    title: "Report " + i,
  }));
  await open(page, state, "#page=Products&section=Feedback&product=relish");
  const visible = page.locator(".feedback-item:visible h4");
  await expect(visible).toHaveCount(25);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(visible).toHaveText(["Report 25"]);
  await page.getByPlaceholder("Search feedback").fill("Report 24");
  await expect(visible).toHaveText(["Report 24"]);
});

test("directory alert opens account management with product context", async ({
  page,
}) => {
  const state = workspace();
  state.directory = { enabled: true, providers: [], accounts: [] };
  state.notifications = [
    {
      key: "directory:tools:relish",
      product: "relish",
      active: 1,
      title: "Tools · Discovery overdue",
      severity: "warning",
      updated: "2026-06-01T00:00:00Z",
    },
  ];
  await open(page, state, "#page=Home");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await page
    .getByRole("button", { name: "Manage accounts", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Connected accounts" }),
  ).toBeVisible();
  await expect(page.locator("#product")).toHaveValue("relish");
});

test("GitHub editor only offers repositories mapped to the selected product", async ({
  page,
}) => {
  const state = workspace();
  state.directory = {
    enabled: true,
    providers: [{ id: "github", name: "GitHub", permission: "Metadata read" }],
    accounts: [
      {
        id: "connection",
        label: "Engineering",
        provider: "github",
        resources: [{ name: "owner/private", resource: "45", available: 1 }],
        mappings: [{ scope: "relish", resource: "45" }],
      },
    ],
  };
  await open(page, state, "#page=Integrations&section=GitHub");
  await page.getByRole("button", { name: "Configure repository" }).click();
  const dialog = page.getByRole("dialog", { name: "Configure repository" });
  await dialog
    .getByRole("combobox", { name: "Product", exact: true })
    .selectOption("relish");
  const access = dialog.getByLabel("Repository access");
  await access.selectOption("owner/private");
  await expect(dialog.getByLabel("GitHub repository")).toHaveValue(
    "owner/private",
  );
  await dialog
    .getByRole("combobox", { name: "Product", exact: true })
    .selectOption("votic");
  await expect(access.locator("option")).toHaveCount(1);
  await expect(dialog.getByLabel("GitHub repository")).toHaveValue("");
});

test("account history shows redacted failures and cancels only the visible discovery", async ({
  page,
}) => {
  const state = workspace();
  const started = Date.parse("2026-06-30T19:00:00Z");
  const account = {
    id: "account",
    provider: "github",
    label: "Engineering",
    minutes: 60,
    revision: 2,
    resources: [],
    mappings: [],
    remaining: null,
    lease_until: started + 60000,
    due: started,
    runs: [
      { id: "active", outcome: "Running", started },
      {
        id: "prior",
        outcome: "Failed",
        started: started - 3600000,
        finished: started - 3599000,
        reason: "Rate limited",
      },
    ],
  };
  state.directory = {
    enabled: true,
    providers: [{ id: "github", name: "GitHub", permission: "Metadata" }],
    accounts: [account],
  };
  const sent = [];
  await page.route("**/api/provider-account", (r) => {
    sent.push(r.request().postDataJSON());
    account.lease_until = null;
    account.runs[0].outcome = "Cancelled";
    account.runs[0].finished = started + 2000;
    return r.fulfill({ json: {} });
  });
  await open(page, state, "#page=Integrations&section=Accounts");
  await page
    .locator("summary")
    .filter({ hasText: "Discovery history" })
    .click();
  await expect(page.locator(".registry ol")).toContainText("Rate limited");
  await page.getByRole("button", { name: "Cancel discovery" }).click();
  await expect(
    page.getByRole("button", { name: "Cancel discovery" }),
  ).toHaveCount(0);
  expect(sent[0]).toMatchObject({
    id: "account",
    revision: "2",
    action: "cancel",
    run: "active",
  });
  await page
    .locator("summary")
    .filter({ hasText: "Discovery history" })
    .click();
  await expect(page.locator(".registry ol")).toContainText("Cancelled");
});

test("automatic refresh targets the selected repository binding", async ({
  page,
}) => {
  const state = workspace();
  const binding = {
    product: "relish",
    repository: "owner/private",
    account: "connection",
    resource: "45",
  };
  state.integrations = [
    binding,
    { product: "votic", repository: "owner/public" },
  ];
  let sent;
  await page.route("**/api/integrations/schedule", (r) => {
    sent = r.request().postDataJSON();
    return r.fulfill({ json: {} });
  });
  await open(page, state, "#page=Integrations&section=GitHub");
  const interval = page.getByLabel("Automatic GitHub refresh");
  await expect(interval).toHaveValue("0");
  await interval.selectOption("360");
  await page.getByRole("button", { name: "Save refresh schedule" }).click();
  await expect.poll(() => sent).toEqual({ ...binding, minutes: "360" });
});

test("Firebase project options expire on token change and disconnect uses the visible revision", async ({
  page,
}) => {
  const state = workspace();
  state.firebase = [
    {
      product: "relish",
      project: "first-project",
      revision: "original",
      status: "connected",
    },
  ];
  await page.route("**/api/integrations/firebase-list", (r) =>
    r.fulfill({ json: [{ id: "first-project", label: "First" }] }),
  );
  let sent;
  await page.route("**/api/integrations/firebase-disconnect", (r) => {
    sent = r.request().postDataJSON();
    return r.fulfill({ json: {} });
  });
  await open(page, state, "#page=Integrations&section=Firebase");
  const token = page.getByLabel("Short-lived OAuth access token");
  await token.fill("synthetic-google-token");
  await page.getByRole("button", { name: "Find Firebase projects" }).click();
  await expect(page.locator("#firebase-projects option")).toHaveCount(1);
  await page.getByLabel("Firebase project ID").fill("first-project");
  await token.fill("different-google-token");
  await expect(page.locator("#firebase-projects option")).toHaveCount(0);
  await expect(page.getByLabel("Firebase project ID")).toHaveValue("");
  await page.getByText("Disconnect Firebase", { exact: true }).click();
  await page.getByLabel(/Remove this saved token/).check();
  await page
    .getByRole("button", { name: "Remove Firebase connection" })
    .click();
  await expect
    .poll(() => sent)
    .toEqual({
      product: "relish",
      project: "first-project",
      revision: "original",
      confirm: "disconnect",
    });
});

test("PostHog activity requires explicit approval and stays within product and month", async ({
  page,
}) => {
  const state = workspace();
  const mapping = { account: "ac", resource: "12", scope: "relish" };
  state.directory = {
    enabled: true,
    accounts: [
      {
        id: "ac",
        provider: "posthogEU",
        label: "Europe",
        revision: 1,
        resources: [{ name: "Relish activity", resource: "12", available: 1 }],
        mappings: [mapping, { ...mapping, scope: "votic" }],
      },
    ],
    providers: [{ id: "posthogEU", name: "PostHog EU" }],
  };
  state.posthog = [
    {
      ...mapping,
      month: "2026-06",
      synced: Date.parse("2026-06-30T18:00:00Z"),
      people: 543,
      events: 984,
      views: 672,
    },
  ];
  let sent;
  await page.route("**/api/posthog-activity", (r) => {
    sent = r.request().postDataJSON();
    return r.fulfill({ json: {} });
  });
  await open(page, state, "#page=Products&product=relish&section=Analytics");
  const button = page.getByRole("button", { name: "Refresh PostHog activity" });
  await expect(page.getByText("543", { exact: true })).toBeVisible();
  await expect(page.getByText(/Partial month/)).toBeVisible();
  await button.click();
  expect(sent).toBeUndefined();
  await page.getByLabel(/Authorize one aggregate/).check();
  await button.click();
  await expect
    .poll(() => sent)
    .toEqual({
      ...mapping,
      month: "2026-06",
      revision: "1",
      consent: "aggregate",
    });
});

test("Google callback clears the address bar and exchanges one code only with Prism", async ({
  page,
}) => {
  const requests = [];
  await page.route("**/api/google/finish", (r) => {
    requests.push({
      body: r.request().postDataJSON(),
      origin: r.request().headers().origin,
    });
    return r.fulfill({ status: 400, json: {} });
  });
  await page.goto("/google/return?code=mock-code&state=mock-value");
  await expect(page.getByRole("status")).toHaveText(/could not be saved/);
  expect(new URL(page.url()).search).toBe("");
  expect(requests).toEqual([
    {
      body: { code: "mock-code", state: "mock-value" },
      origin: new URL(page.url()).origin,
    },
  ]);
  await page.goto("/google/return?error=access_denied&state=mock-value");
  await expect(page.getByRole("status")).toHaveText(/could not be saved/);
  expect(requests.length).toBe(1);
});

test("Google consent form submits only the selected service and clears the client secret after rejection", async ({
  page,
}) => {
  const state = workspace();
  state.directory = {
    enabled: true,
    accounts: [],
    providers: [
      {
        id: "googleAnalytics",
        name: "Google Analytics",
        permission: "analytics.readonly",
      },
      {
        id: "googleCloud",
        name: "Google Cloud",
        permission: "cloud-platform.read-only",
      },
    ],
  };
  let sent;
  await page.route("**/api/google/start", (r) => {
    sent = r.request().postDataJSON();
    return r.fulfill({ status: 400, json: {} });
  });
  await open(page, state, "#page=Integrations&section=Accounts");
  await page.getByText("Authorize Google Analytics", { exact: true }).click();
  const form = page.locator('form[data-form="google/start"]:visible');
  await form.getByLabel("Account label").fill("Traffic");
  await form
    .getByLabel("Google client ID")
    .fill("mock-analytics.apps.googleusercontent.com");
  const secret = form.getByLabel("Google client secret");
  await secret.fill("synthetic-google-secret");
  await form.getByRole("button").click();
  await expect.poll(() => sent?.provider).toBe("googleAnalytics");
  await expect(secret).toHaveValue("");
  await expect(page.locator("body")).not.toContainText(
    "synthetic-google-secret",
  );
  // Google's page never opens (204), as when the owner stops it. The other forms still work.
  let opened = false;
  await page.route("https://accounts.google.com/**", (r) => {
    opened = true;
    return r.fulfill({ status: 204 });
  });
  await page.route("**/api/google/start", (r) =>
    r.fulfill({ json: { url: "https://accounts.google.com/consent" } }),
  );
  await secret.fill("synthetic-google-secret");
  await form.getByRole("button").click();
  await expect.poll(() => opened).toBe(true);
  await expect(page.locator("#content")).toHaveJSProperty("inert", false);
});

test("Marketing Analytics separates mapped GA4 and Search Console totals", async ({
  page,
}) => {
  const state = workspace();
  state.directory = {
    enabled: true,
    accounts: ["googleAnalytics", "googleSearch"].map((provider) => ({
      id: provider,
      label: "Traffic",
      provider,
      revision: 1,
      resources: [{ name: "Website", resource: "12", available: 1 }],
      mappings: [{ scope: "relish", resource: "12" }],
    })),
  };
  state.googleActivity = state.directory.accounts.map((a) => ({
    account: a.id,
    resource: "12",
    scope: "relish",
    month: "2026-06",
    synced: Date.parse("2026-06-30T18:00:00Z"),
    metrics:
      a.provider === "googleAnalytics"
        ? {
            activeUsers: 105,
            sessions: 126,
            engagedSessions: 83,
            screenPageViews: 320,
            eventCount: 543,
            keyEvents: 2.5,
          }
        : { clicks: 10, impressions: 200, ctr: 0.05, position: 2.3 },
  }));
  await open(
    page,
    state,
    "#page=Marketing&section=Marketing+Analytics&product=relish",
  );
  await expect(
    page.getByRole("heading", { name: "GA4 · Website" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Search Console · Website" }),
  ).toBeVisible();
  await expect(
    page.locator(".activity-counts").filter({ hasText: "CTR" }),
  ).toContainText("5%");
  await expect(
    page.locator(".activity-counts").filter({ hasText: "Active users" }),
  ).toContainText("105");
});

test("Google revocation is separate from disconnect and reports uncertain outcomes", async ({
  page,
}) => {
  const state = workspace();
  state.directory = {
    enabled: true,
    providers: [
      {
        id: "googleAnalytics",
        name: "Google Analytics",
        permission: "analytics.readonly",
      },
    ],
    accounts: [
      {
        id: "ac",
        provider: "googleAnalytics",
        revision: 3,
        label: "Web",
        minutes: 1440,
        resources: [],
        mappings: [],
        remaining: null,
      },
    ],
  };
  const calls = [];
  await page.route("**/api/google/revoke", (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ status: 400, json: {} });
  });
  await open(page, state, "#page=Integrations&section=Accounts");
  await page.getByText("Manage access", { exact: true }).click();
  const revoke = page.getByRole("button", { name: "Revoke Google access" });
  await revoke.click();
  expect(calls).toEqual([]);
  await page.getByLabel(/Revoke at Google/).check();
  await revoke.click();
  await expect(page.getByText(/Revocation status uncertain/)).toBeVisible();
  expect(calls).toEqual([
    { id: "ac", revision: "3", confirm: "revoke-google-grant" },
  ]);
  await expect(
    page.getByRole("button", { name: "Disconnect", exact: true }),
  ).toBeVisible();
});

test("automatic activity reports start only with explicit consent and remain stoppable on provider failure", async ({
  page,
}) => {
  const state = workspace();
  const mapping = { scope: "relish", resource: "12", account: "ac" };
  const a = {
    id: "ac",
    provider: "posthog",
    revision: 1,
    label: "Events",
    resources: [{ name: "Site", resource: "12", available: 1 }],
    mappings: [mapping],
  };
  state.directory = { enabled: true, accounts: [a] };
  const calls = [];
  await page.route("**/api/activity-schedule", (r) => {
    calls.push(r.request().postDataJSON());
    state.reportSchedules =
      calls.length === 1
        ? [
            {
              ...mapping,
              id: "job",
              days: 7,
              due: Date.parse("2026-07-07T00:00:00Z"),
              expires: Date.parse("2026-07-30T00:00:00Z"),
            },
          ]
        : [];
    a.error = "Permission denied";
    return r.fulfill({ json: {} });
  });
  await open(page, state, "#page=Products&product=relish&section=Analytics");
  await page.getByText("Automatic reports · Off").click();
  const schedule = page.getByRole("button", { name: "Schedule reports" });
  await schedule.click();
  expect(calls).toEqual([]);
  await page.getByLabel(/Authorize recurring queries/).check();
  await schedule.click();
  await page.getByText("Automatic reports · Weekly").click();
  await expect(page.getByText(/Paused until access is restored/)).toBeVisible();
  await page.getByRole("button", { name: "Stop automatic reports" }).click();
  await expect(page.getByText("Automatic reports · Off")).toBeVisible();
  expect(calls).toEqual([
    { ...mapping, revision: "1", confirm: "authorize-30-days", interval: "7" },
    { ...mapping, revision: "1", stop: "job" },
  ]);
});
