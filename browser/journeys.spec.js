// The critical journeys from docs/PRODUCT_CAPABILITIES.json, each on a hosted
// Prism of its own with real SQLite databases. Every journey also meets a
// refusal or an interruption, and a restart. Providers are stand-ins, so these
// tests say nothing about live provider availability.
import { execFileSync } from "node:child_process";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import {
  account,
  add_application,
  card,
  connect_revenuecat,
  open_business,
  open_section,
  password,
  record,
  sign_in,
  start_hosted,
  submit,
} from "./hosted.js";

const clock = "2026-11-20T10:00:00Z";
const secret = "test-webhook-authorization-value-long-enough";
const status = (page) => page.locator("#status");
const panel = (page) => page.locator("[data-insight]:visible");
/** A sign-in ends after a while, so days later the owner signs in again. */
const sign_in_again = async (page) => {
  await page.goto("/");
  await sign_in(page, "a@example.com");
};
let prism;
test.beforeEach(async () => {
  prism = await start_hosted(clock);
});
test.afterEach(async () => {
  await prism.close();
});

test("a recovered account keeps its records, ends old sessions and stays apart from other businesses", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  const recovery = await open_business(page, "a@example.com");
  await add_application(page, "Private A");

  const other = await prism.visitor(browser);
  await open_business(other, "b@example.com");
  await expect(other.locator("#content")).not.toContainText("Private A");

  const recovering = await prism.visitor(browser);
  await recovering.goto("/");
  const renewed = "a-new-secure-password";
  const recover = (code) =>
    account(recovering, "recover", {
      Email: "a@example.com",
      Password: renewed,
      "Recovery code": code,
    });
  const result = recovering.locator("#recovery-result");
  await recover("0".repeat(64));
  await expect(result).toContainText(/unable|invalid|check/i);
  // The refused attempt changed nothing: the first session still works.
  await page.reload();
  await expect(page.locator(".products")).toContainText("Private A");
  await recover(recovery);
  await expect(result).toContainText("shown once");

  await page.reload();
  await expect(page.locator("#account")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Private A");
  await prism.stop();
  await prism.start();
  await account(page, "login", { Email: "a@example.com", Password: password });
  await expect(page.locator("#recovery-result")).not.toBeEmpty();
  await expect(page.locator("#account")).toBeVisible();
  await sign_in(page, "a@example.com", renewed);
  await expect(page.locator(".products")).toContainText("Private A");
  await recover(recovery);
  await expect(result).not.toContainText("shown once");
  await other.reload();
  await expect(other.locator("#title")).toBeVisible();
  await expect(other.locator("body")).not.toContainText("Private A");
});

test("Product Headquarters agrees with Home on a phone and keeps each product's events apart", async ({
  browser,
}) => {
  const page = await prism.visitor(browser, {
    viewport: { width: 390, height: 844 },
  });
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await add_application(page, "Beta");
  await record(page, "Alpha", "revenue", "300", "2026-11-03");
  await record(page, "Beta", "revenue", "200", "2026-11-04");
  await open_section(page, "page=Home");
  await expect(card(page, "Monthly revenue")).toHaveText("$500");
  await page
    .locator(".products")
    .getByRole("button", { name: /Alpha/ })
    .click();
  await expect(page.locator("#title")).toContainText("Alpha");
  await expect(card(page, "Monthly revenue")).toHaveText("$300");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  const product = await page.locator("#product").inputValue();
  const behavior = (id) =>
    open_section(page, "page=Intelligence&section=User+behavior&product=" + id);
  await behavior(product);
  await panel(page)
    .getByRole("button", { name: "Funnel and features" })
    .click();
  await panel(page).getByRole("button", { name: "Set event names" }).click();
  const events = page.getByRole("dialog");
  await events.getByLabel("Step 1 name").fill("Alpha sign up");
  await events.getByLabel("Event").nth(0).fill("signed_up");
  await events.getByRole("button", { name: "Add step" }).click();
  await events.getByLabel("Step 2 name").fill("Alpha paid");
  await events.getByLabel("Event").nth(1).fill("purchase");
  // The connection drops while saving. Nothing is lost, and saving again works.
  await prism.stop();
  await events.getByRole("button", { name: "Save event names" }).click();
  await expect(events.getByRole("alert")).not.toBeEmpty();
  await expect(events.getByLabel("Step 2 name")).toHaveValue("Alpha paid");
  await prism.start();
  await events.getByRole("button", { name: "Save event names" }).click();
  await expect(panel(page)).toContainText("Alpha paid");
  const beta = await page
    .locator("#product option", { hasText: "Beta" })
    .getAttribute("value");
  await behavior(beta);
  await expect(panel(page)).toContainText("No analytics source is assigned");
  await expect(panel(page)).not.toContainText("Alpha paid");
});

test("RevenueCat sales count once, leave out test purchases and subtract refunds", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const webhook = await connect_revenuecat(page, "Alpha", "app-a", secret);
  const sale = {
    id: "sale",
    app_id: "app-a",
    environment: "PRODUCTION",
    type: "INITIAL_PURCHASE",
    transaction_id: "transaction-1",
    price: 40,
    purchased_at_ms: Date.parse("2026-11-02T09:00:00Z"),
  };
  const events = [
    sale,
    { ...sale, id: "same-transaction" },
    { ...sale, id: "sandbox", transaction_id: "t-2", environment: "SANDBOX" },
    { ...sale, id: "second", transaction_id: "transaction-3", price: 25 },
    {
      ...sale,
      id: "refund",
      transaction_id: "transaction-3",
      type: "CANCELLATION",
      cancel_reason: "CUSTOMER_SUPPORT",
      price: -25,
      event_timestamp_ms: Date.parse("2026-11-05T09:00:00Z"),
    },
  ];
  expect(await prism.deliver(webhook, "wrong", sale)).toBe(401);
  const shown = async () => {
    await page.reload();
    await open_section(page, "page=Finance&section=Financial+reports");
    await page.locator("#provider-report").click();
    const output = page.locator("#report-output");
    const figures = output.locator("dt", { hasText: "monthly" });
    return figures.locator("xpath=following-sibling::dd[1]");
  };
  const totals = (gross, refunds, net) =>
    new RegExp(`gross\\s*${gross}\\s*refunds\\s*${refunds}\\s*net\\s*${net}$`);
  // The refused delivery left nothing behind.
  await expect(await shown()).toHaveText(totals(0, 0, 0));
  for (const event of events)
    expect(await prism.deliver(webhook, secret, event)).toBe(200);
  await expect(await shown()).toHaveText(totals(6500, 2500, 4000));
  // RevenueCat sends events again after an outage.
  await prism.stop();
  await prism.start();
  for (const event of events)
    expect(await prism.deliver(webhook, secret, event)).toBe(200);
  await expect(await shown()).toHaveText(totals(6500, 2500, 4000));
});

test("profit counts a shared invoice once and never shows zero for a month without records", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await add_application(page, "Beta");
  await record(page, "Alpha", "revenue", "100", "2026-11-03");
  await open_section(page, "page=Finance&section=Operating+costs");
  const usage = page.locator('form[data-form="costs/usage"]:visible');
  await usage.getByLabel("Supplier").fill("Shared hosting");
  await usage.getByLabel("Recorded cost (USD cents)").fill("3000");
  await usage.getByLabel("Invoice reference").fill("Invoice 1");
  await usage.getByLabel("Cost date").fill("2026-11-10");
  // The server stops before the invoice is saved, so nothing may be claimed.
  await prism.stop();
  await usage.getByRole("button", { name: "Record usage cost" }).click();
  await expect(status(page)).not.toContainText("Changes saved");
  await prism.start();
  await submit(page, usage, "Record usage cost");
  await open_section(page, "page=Finance&section=Shared+allocation");
  const invoice = page.locator(".shared-cost").filter({ hasText: "Invoice 1" });
  await expect(invoice).toHaveCount(1);
  await invoice.getByLabel("Alpha allocation (%)", { exact: true }).fill("50");
  await invoice.getByLabel("Beta allocation (%)", { exact: true }).fill("50");
  await submit(page, invoice.locator("form"), "Save allocation");
  await prism.stop();
  await prism.start();
  await page.reload();
  const profit = async (month) => {
    await open_section(
      page,
      "page=Finance&section=Profitability&month=" + month,
    );
    await expect(page.locator("#month")).toHaveValue(month);
    return panel(page)
      .getByRole("article")
      .filter({ hasText: "Operating profit" })
      .locator("strong");
  };
  await expect(await profit("2026-11")).toHaveText("$70.00");
  await expect(await profit("2026-10")).toHaveText("Unavailable");
});

test("subscription analytics separates customers from subscriptions and spreads annual plans", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await open_section(page, "page=Finance&section=Subscriptions");
  await expect(page.locator("#content")).toContainText("Unavailable");
  const webhook = await connect_revenuecat(page, "Alpha", "app-a", secret);
  const bought = Date.parse("2026-11-02T09:00:00Z");
  const purchase = (id, price, days, more) => ({
    id,
    app_id: "app-a",
    environment: "PRODUCTION",
    type: "INITIAL_PURCHASE",
    transaction_id: id,
    original_transaction_id: id,
    app_user_id: "customer-1",
    store: "APP_STORE",
    product_id: "plan-" + days,
    price,
    purchased_at_ms: bought,
    event_timestamp_ms: bought,
    expiration_at_ms: bought + days * 86400000,
    ...more,
  });
  const refused = purchase("refused", 50, 30, { app_user_id: "c-3" });
  expect(await prism.deliver(webhook, "wrong " + secret, refused)).toBe(401);
  for (const event of [
    purchase("monthly", 10, 30),
    purchase("annual", 120, 365),
    purchase("test", 10, 30, { environment: "SANDBOX", app_user_id: "c-2" }),
  ])
    expect(await prism.deliver(webhook, secret, event)).toBe(200);
  await prism.stop();
  await prism.start();
  await page.reload();
  await open_section(page, "page=Finance&section=Subscriptions");
  const figure = (name) =>
    panel(page)
      .getByRole("article")
      .filter({ hasText: name })
      .locator("strong");
  await expect(figure("Active subscriptions")).toHaveText("2");
  await expect(figure("Paying customers")).toHaveText("1");
  await expect(figure("Longer plans spread per month")).toHaveText("$20.00");
});

test("a refused or expired Google grant saves nothing new and keeps the last good directory", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  const token = "POST https://oauth2.googleapis.com/token";
  const sites = "GET https://www.googleapis.com/webmasters/v3/sites";
  const grant = {
    access_token: "test-access-token-for-journeys",
    refresh_token: "test-refresh-token-for-journeys",
    token_type: "Bearer",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/webmasters.readonly",
  };
  const directory = {
    body: {
      siteEntry: [
        { siteUrl: "https://alpha.example/", permissionLevel: "siteOwner" },
      ],
    },
  };
  const authorize = async (answer) => {
    await page.goto("/#page=Integrations&section=Accounts");
    const search = page
      .getByRole("article")
      .filter({ hasText: "Search Console" })
      .last();
    await search.getByText("Authorize Search Console").click();
    await search.getByLabel("Account label").fill("Search owner");
    await search
      .getByLabel("Google client ID")
      .fill("example-123.apps.googleusercontent.com");
    await search.getByLabel("Google client secret").fill("test-client-secret");
    await search.getByRole("button", { name: "Continue to Google" }).click();
    await page.getByRole("link", { name: answer }).click();
  };
  const accounts = async () => {
    await page.goto("/#page=Integrations&section=Accounts");
    await expect(page.locator(".registry")).toBeVisible();
    return page.locator(".registry");
  };
  await authorize("Refuse");
  await expect(page.getByRole("status")).toContainText("could not be saved");
  // Google answers without the lasting access that was asked for.
  await prism.provide({
    [token]: { body: { ...grant, refresh_token: undefined } },
  });
  await authorize("Allow");
  await expect(page.getByRole("status")).toContainText("could not be saved");
  await expect(await accounts()).toContainText("No saved accounts.");

  await prism.provide({ [token]: { body: grant }, [sites]: directory });
  await authorize("Allow");
  await page.waitForURL("**/#page=Integrations&section=Accounts*");
  const saved = page
    .getByRole("article")
    .filter({ hasText: "Search owner · Search Console" });
  await expect(async () => {
    await accounts();
    await page.locator("#refresh-directory").click();
    await expect(saved).toContainText("Directory synced", { timeout: 1000 });
  }).toPass();
  await expect(saved).toContainText("https://alpha.example/");
  // The directory of services tells the same.
  await page.goto("/#page=Integrations&section=Directory");
  const service = (name) =>
    page.getByRole("article").filter({
      has: page.getByRole("heading", { name, exact: true }),
    });
  await expect(service("Google Search Console")).toContainText(
    "Search owner · Directory synced",
  );
  await expect(service("Google Analytics")).toContainText("Disconnected");

  // Two days later Google no longer accepts the grant.
  await prism.stop();
  await prism.provide({ [token]: { status: 400 } });
  await prism.start("2026-11-22T10:00:00Z");
  await sign_in_again(page);
  await expect(async () => {
    await accounts();
    await page.reload();
    await expect(saved).toContainText("Discovery failed", { timeout: 1000 });
  }).toPass();
  await expect(saved).not.toContainText("Directory synced");
  await expect(saved).toContainText("previous inventory may be stale");
  await expect(saved).toContainText("Completed");
  await prism.provide({ [token]: { body: grant }, [sites]: directory });
  await prism.stop();
  await prism.start("2026-11-24T10:00:00Z");
  await sign_in_again(page);
  await expect(async () => {
    await accounts();
    await page.reload();
    await expect(saved).toContainText("Directory synced", { timeout: 1000 });
  }).toPass();
});

test("a revenue goal shows its pace, survives a restart and closes with one outcome", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await record(page, "Alpha", "revenue", "500", "2026-11-05");
  await open_section(page, "page=Intelligence&section=Goals");
  await panel(page).getByText("Add a goal", { exact: true }).click();
  const goal = panel(page).locator("form", { hasText: "Save goal" });
  await goal.locator("[name=metric]").selectOption("monthly_revenue");
  await goal.getByRole("button", { name: "Next" }).click();
  await goal.locator("[name=target]").fill("1500");
  await goal.getByRole("button", { name: "Next" }).click();
  await goal.locator("[name=cadence]").selectOption("monthly");
  await goal.locator("[name=starts]").fill("2026-11-01");
  await prism.stop();
  await goal.getByRole("button", { name: "Save goal" }).click();
  await expect(goal.getByRole("alert")).not.toBeEmpty();
  await prism.start();
  await goal.getByRole("button", { name: "Save goal" }).click();
  const saved = panel(page)
    .getByRole("listitem")
    .filter({ hasText: "target $1,500" });
  await expect(saved).toHaveCount(1);
  // A third of the target when two thirds of the month are gone.
  await expect(saved.locator(".status")).toHaveText(/behind|at risk/i);
  await prism.stop();
  await prism.start("2026-12-02T10:00:00Z");
  await page.context().clock.setSystemTime("2026-12-02T10:00:00Z");
  await sign_in_again(page);
  await open_section(page, "page=Intelligence&section=Goals");
  // December has no records yet, so it is unknown rather than zero.
  await expect(saved.locator(".goal-head > .status")).toHaveText("Unavailable");
  const history = async () => {
    await page.reload();
    await panel(page).getByRole("heading", { name: "Goal history" }).click();
    return panel(page).getByRole("row", { name: /Monthly gross revenue/ });
  };
  await expect(async () => {
    await expect(
      (await history()).filter({ hasText: "Not reached" }),
    ).toHaveCount(1, { timeout: 1000 });
  }).toPass();
  await prism.stop();
  await prism.start("2026-12-02T12:00:00Z");
  await expect(
    (await history()).filter({ hasText: "Not reached" }),
  ).toHaveCount(1);
});

test("a briefing uses recorded evidence, names what is missing and is written once", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await record(page, "Alpha", "revenue", "125", "2026-10-05");
  await open_section(page, "page=Intelligence&section=Briefings");
  const generate = async () => {
    await panel(page).getByText("Generate a briefing now").click();
    const form = panel(page).locator("form", { hasText: "Generate briefing" });
    await form.locator("[name=cadence]").selectOption("monthly");
    await form.getByRole("button", { name: "Generate briefing" }).click();
    return form;
  };
  const { stop, start } = prism;
  await expect(panel(page)).toContainText("No briefings yet");
  await stop();
  const refused = await generate();
  await expect(refused.getByRole("alert")).not.toBeEmpty();
  await start();
  await refused.getByRole("button", { name: "Generate briefing" }).click();
  await expect(panel(page)).toContainText("$125");
  await expect(panel(page)).toContainText(/unavailable|missing|not recorded/i);
  const again = await generate();
  await expect(again.getByRole("alert")).toContainText("Wait five minutes");
  await stop();
  await start();
  await page.reload();
  await expect(panel(page)).toContainText("$125");
  await panel(page).getByRole("button", { name: "Archive" }).click();
  await expect(panel(page).getByRole("listitem")).toHaveCount(1);
});

test("a form cannot be changed while its save is still loading", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await add_application(page, "Beta");
  let answer;
  const held = new Promise((resolve) => (answer = resolve));
  await page.route("**/api/state", async (route) => {
    await held;
    await route.fallback();
  });
  let arrive;
  const saving = new Promise((resolve) => (arrive = resolve));
  await page.route("**/api/entries", async (route) => {
    await saving;
    await route.fallback();
  });
  await open_section(page, "page=Finance&section=Revenue");
  const form = page.locator("form[data-form=entries]:visible");
  const product = form.getByRole("combobox", { name: "Product" });
  await product.selectOption({ label: "Beta" });
  await form.getByLabel("Amount (USD)").fill("300");
  await form.getByLabel("Date").fill("2026-11-03");
  await form.getByRole("button", { name: "Save record" }).click();
  // Other forms on the page wait too, from the moment the save is sent.
  await expect(page.locator("#content")).toHaveJSProperty("inert", true);
  arrive();
  await expect(status(page)).toContainText("Loading workspace");
  // A choice made now would be reset, and the next record misfiled.
  const reachable = () =>
    product.evaluate((field) => {
      field.focus();
      return document.activeElement === field;
    });
  expect(await reachable()).toBe(false);
  answer();
  await expect(status(page)).toContainText("Changes saved");
  expect(await reachable()).toBe(true);
});

test("a record sent again after its answer was lost is counted once", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await open_section(page, "page=Finance&section=Revenue");
  const form = page.locator("form[data-form=entries]:visible");
  await form.getByLabel("Type").selectOption("revenue");
  await form.getByLabel("Amount (USD)").fill("300");
  await form.getByLabel("Date").fill("2026-11-03");
  // Prism stores the record, and the connection ends before it can say so.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (address, options) => {
      const answer = await send(address, options);
      if (address !== "/api/entries") return answer;
      window.fetch = send;
      throw TypeError("Failed to fetch");
    };
  });
  const save = form.getByRole("button", { name: "Save record" });
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await save.click();
  await expect(status(page)).toContainText("Changes saved");
  await open_section(page, "page=Home");
  await expect(card(page, "Monthly revenue")).toHaveText("$300");
});

test("a financial record retried after reopening Finance is counted once", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await open_section(page, "page=Finance&section=Revenue");
  const form = page.locator("form[data-form=entries]:visible");
  await form.getByLabel("Type").selectOption("revenue");
  await form.getByLabel("Amount (USD)").fill("300");
  await form.getByLabel("Date").fill("2026-11-03");
  // Prism stores the record, and the connection ends before it can say so.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (address, options) => {
      const answer = await send(address, options);
      if (address !== "/api/entries") return answer;
      window.fetch = send;
      throw TypeError("Failed to fetch");
    };
  });
  const save = form.getByRole("button", { name: "Save record" });
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await open_section(page, "page=Home");
  await page.reload();
  await open_section(page, "page=Finance&section=Revenue");
  await form.getByLabel("Type").selectOption("revenue");
  await form.getByLabel("Amount (USD)").fill("300");
  await form.getByLabel("Date").fill("2026-11-03");
  await save.click();
  await expect(status(page)).toContainText("Changes saved");
  await open_section(page, "page=Home");
  await expect(card(page, "Monthly revenue")).toHaveText("$300");
});

// The next request to this address reaches Prism, but its answer is lost.
const lose_answer = (page, path) =>
  page.evaluate((lost) => {
    const send = window.fetch;
    window.fetch = async (address, options) => {
      const answer = await send(address, options);
      if (address !== lost) return answer;
      window.fetch = send;
      throw TypeError("Failed to fetch");
    };
  }, path);
async function fill_record(page, amount) {
  await open_section(page, "page=Finance&section=Revenue");
  const form = page.locator("form[data-form=entries]:visible");
  await form.getByLabel("Type").selectOption("revenue");
  await form.getByLabel("Amount (USD)").fill(amount);
  await form.getByLabel("Date").fill("2026-11-03");
  return form.getByRole("button", { name: "Save record" });
}
async function expect_revenue(page, amount) {
  await open_section(page, "page=Home");
  await expect(card(page, "Monthly revenue")).toHaveText(amount);
}

test("a pending sale survives an intervening offline save in the reopened form", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const save = await fill_record(page, "300");
  await lose_answer(page, "/api/entries");
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await open_section(page, "page=Home");
  await page.reload();
  await fill_record(page, "400");
  await page.route(
    "**/api/entries",
    (route) => route.abort("internetdisconnected"),
    { times: 1 },
  );
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await page
    .locator("form[data-form=entries]:visible")
    .getByLabel("Amount (USD)")
    .fill("300");
  await save.click();
  await expect(status(page)).toContainText("Changes saved");
  await page.reload();
  await expect_revenue(page, "$300");
});

test("a sale corrected after another amount was stored is refused until the page is reloaded", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const save = await fill_record(page, "300");
  await lose_answer(page, "/api/entries");
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await open_section(page, "page=Home");
  await page.reload();
  await fill_record(page, "400");
  await lose_answer(page, "/api/entries");
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await page
    .locator("form[data-form=entries]:visible")
    .getByLabel("Amount (USD)")
    .fill("300");
  // Trying once more must not get past the refusal.
  for (const time of ["first", "second"])
    await test.step(time + " save", async () => {
      await status(page).evaluate((line) => (line.textContent = ""));
      await save.click();
      await expect(status(page)).toContainText(
        "already saved with other values",
      );
    });
  // Both records are stored and shown, and the first is still recognized.
  await page.reload();
  await expect_revenue(page, "$700");
  await (await fill_record(page, "300")).click();
  await expect(status(page)).toHaveText(/· Changes saved$/);
  await expect_revenue(page, "$700");
});

test("a financial record saved again after the refresh failed is counted once, and an equal one entered later is new", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const save = await fill_record(page, "300");
  for (const time of ["first", "second"])
    await test.step(time + " save", async () => {
      await lose_answer(page, "/api/state");
      await save.click();
      await expect(status(page)).toContainText("Changes saved. Reload");
      await expect(save).toBeEnabled();
      await status(page).evaluate((line) => (line.textContent = ""));
    });
  // Leaving without a reload gives an empty form, so this is another sale.
  await open_section(page, "page=Home");
  await (await fill_record(page, "300")).click();
  await expect(status(page)).toHaveText(/· Changes saved$/);
  await expect_revenue(page, "$600");
});

test("a financial record changed after its answer was lost is refused until the page is reloaded", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const save = await fill_record(page, "300");
  await lose_answer(page, "/api/entries");
  await save.click();
  await expect(status(page)).toHaveClass(/message/);
  await page
    .locator("form[data-form=entries]:visible")
    .getByLabel("Amount (USD)")
    .fill("400");
  await save.click();
  await expect(status(page)).toContainText("already saved with other values");
  await page.reload();
  await expect_revenue(page, "$300");
  await (await fill_record(page, "400")).click();
  await expect(status(page)).toHaveText(/· Changes saved$/);
  await expect_revenue(page, "$700");
});

test("a categorized record retried with its amount written another way is counted once", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  const dialog = page.locator("dialog[open]");
  const save = dialog.getByRole("button", { name: "Save categorized record" });
  const fill = async (amount, product = "All Products") => {
    await open_section(page, "page=Finance&section=Records%20%26%20imports");
    await page.locator("#product").selectOption({ label: product });
    await page
      .getByRole("button", { name: "Add categorized record" })
      .first()
      .click();
    await dialog.getByLabel("Type").selectOption("revenue:subscription");
    await dialog.getByLabel("Amount").fill(amount);
    await dialog.getByLabel("Date").fill("2026-11-03");
  };
  await fill("300");
  await lose_answer(page, "/api/action/record-add");
  await save.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  // A refused amount that looks alike doesn't make Prism forget the first try.
  await page.reload();
  await fill("3,00");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Invalid amount");
  // A campaign adds a field to its product's form, and here it stays empty.
  const added = await page.evaluate(async () => {
    const product = document.querySelector("#product").options[1].value;
    const answer = await fetch("/api/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ product, name: "Launch" }),
    });
    return answer.status;
  });
  expect(added).toBe(201);
  await page.reload();
  await fill("$300.00", "Alpha");
  await expect(dialog.getByLabel("Marketing campaign")).toHaveValue("");
  await lose_answer(page, "/api/action/record-add");
  await save.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByLabel("Amount").fill("300.0");
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect_revenue(page, "$300");
});

test("a video is published once, only after approval and only for its own product", async ({
  browser,
}) => {
  const page = await prism.visitor(browser);
  await open_business(page, "a@example.com");
  await add_application(page, "Alpha");
  await add_application(page, "Beta");
  const upload = "https://www.googleapis.com/upload/youtube/v3/videos";
  const session = "https://www.googleapis.com/upload/session-1";
  await prism.provide({
    "POST https://oauth2.googleapis.com/token": {
      body: {
        access_token: "test-access-token-for-journeys",
        refresh_token: "test-refresh-token-for-journeys",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/youtube.upload",
      },
    },
    "GET https://www.googleapis.com/youtube/v3/channels": {
      body: { items: [{ id: "channel-1", snippet: { title: "Alpha TV" } }] },
    },
    ["POST " + upload]: { headers: { location: session } },
    ["PUT " + session]: [{ status: 308 }, { body: { id: "video-1" } }],
    "GET https://www.googleapis.com/youtube/v3/videos": {
      body: {
        items: [
          { status: { uploadStatus: "processed", privacyStatus: "private" } },
        ],
      },
    },
  });
  const id = (name) =>
    page.locator("#product option", { hasText: name }).getAttribute("value");
  const alpha = await id("Alpha"),
    beta = await id("Beta");
  const social = (product) =>
    open_section(
      page,
      "page=Marketing&section=Social+media&product=" + product,
    );
  const queue = panel(page);
  const prepare = async (product, title) => {
    await social(product);
    await queue.getByRole("button", { name: "Prepare a video post" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Title", { exact: true }).fill(title);
    await form.getByRole("button", { name: "Next" }).click();
    await form.locator("[name=youtube]").selectOption("same");
    await form.locator("[name=instagram]").selectOption("no");
    await form.locator("[name=tiktok]").selectOption("no");
    await form.getByRole("button", { name: "Save drafts" }).click();
    await expect(queue.getByText(title).first()).toBeVisible();
  };
  await prepare(alpha, "Alpha launch");
  await prepare(beta, "Beta launch");
  await social(alpha);
  await expect(queue).toContainText("Alpha launch");
  await expect(queue).not.toContainText("Beta launch");
  // Nothing can be published before the owner has approved the text.
  const publish = queue.getByRole("button", {
    name: "Publish an approved video",
  });
  await expect(publish).toHaveCount(0);
  const waiting = queue
    .getByRole("listitem")
    .filter({ hasText: "Alpha launch" });
  await waiting.last().getByRole("button", { name: "Send for review" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Send for review" }).click();
  await queue.getByRole("button", { name: "Approve", exact: true }).click();
  // Approval needs the owner's own confirmation of the exact text.
  await dialog.getByRole("button", { name: "Approve text" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("I have read this text and approve it").check();
  await dialog.getByRole("button", { name: "Approve text" }).click();
  await expect(queue).toContainText("Connect a YouTube account");

  await queue.getByRole("button", { name: "Accounts" }).click();
  await queue
    .getByRole("button", { name: "Connect a publishing account" })
    .click();
  await dialog.locator("[name=platform]").selectOption("youtube");
  await dialog
    .getByLabel("Client ID or key")
    .fill("example-123.apps.googleusercontent.com");
  await dialog.getByLabel("Client secret").fill("test-client-secret");
  await dialog
    .getByRole("button", { name: "Continue to the platform" })
    .click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page.getByRole("status")).toContainText(
    "YouTube account connected",
  );
  await page.goto("/");
  await expect(status(page)).toContainText("Local records loaded");
  await open_section(
    page,
    "page=Integrations&section=Directory&product=" + alpha,
  );
  const channel = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "YouTube", exact: true }),
  });
  await expect(channel).toContainText("Alpha TV");
  await expect(channel).toContainText("Connected");
  await channel.getByRole("button", { name: "Manage YouTube" }).click();
  await expect(page).toHaveURL(/Social/);
  // The account belongs to Alpha. Beta cannot use it.
  await social(beta);
  await expect(queue).toContainText("Beta launch");
  await queue.getByRole("button", { name: "Accounts" }).click();
  await expect(queue).not.toContainText("Alpha TV");
  await social(alpha);
  await queue.getByRole("button", { name: "Queue" }).click();
  await publish.click();
  const next = dialog.getByRole("button", { name: "Next" });
  await dialog
    .locator("[name=youtube]")
    .selectOption({ label: "Alpha launch" });
  await expect(dialog.locator("[name=youtube]")).not.toContainText("Beta");
  await next.click();
  await dialog.getByLabel("MP4 video").setInputFiles({
    name: "clip.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.concat([
      Buffer.from("\0\0\0\x18ftypmp42"),
      Buffer.alloc(3000),
    ]),
  });
  await next.click();
  await dialog.getByLabel("Made for children").selectOption("no");
  await next.click();
  const uploads = async () =>
    (await prism.calls()).filter((call) => call === "POST " + upload).length;
  const send = dialog.getByRole("button", { name: "Schedule publication" });
  await send.click();
  await expect(dialog).toBeVisible();
  expect(await uploads()).toBe(0);
  await dialog.getByLabel(/Publish this video/).check();
  // The connection drops at the last step. Nothing is claimed or sent.
  await prism.stop();
  await send.click();
  await expect(dialog.getByRole("alert")).not.toBeEmpty();
  await expect(status(page)).not.toContainText("scheduled");
  await prism.start();
  await send.click();
  await expect(status(page)).toContainText(
    "not published until the platform confirms it",
  );
  await expect.poll(uploads).toBe(1);
  await prism.stop();
  await prism.start("2026-11-20T10:10:00Z");
  // A restart may have cut the upload off. Prism finishes it, then asks the platform again a minute later.
  await expect(async () => {
    await page.reload();
    await expect(queue).toContainText(/Processing|Published/, {
      timeout: 1000,
    });
    await expect(queue).not.toContainText("Uploading");
  }).toPass();
  await prism.stop();
  await prism.start("2026-11-20T10:20:00Z");
  await expect(async () => {
    await page.reload();
    await queue.getByRole("button", { name: "History" }).click();
    await expect(
      queue.getByRole("article").filter({ hasText: "Published" }),
    ).toContainText("1", { timeout: 1000 });
  }).toPass();
  expect(await uploads()).toBe(1);
  await expect(publish).toHaveCount(0);
});

test("an encrypted backup brings back the records it was made from, and a damaged one is refused", async ({
  browser,
}) => {
  const folder = await mkdtemp(join(tmpdir(), "prism-backups-"));
  const at = (name) => join(folder, name);
  const backup = (command, source, target) =>
    execFileSync(
      process.execPath,
      ["scripts/backup.js", command, source, target, "--server-stopped"],
      {
        env: { ...process.env, PRISM_BACKUP_KEY: "cd".repeat(32) },
        stdio: "pipe",
      },
    );
  const page = await prism.visitor(browser);
  const gross = async (amount) => {
    await open_section(page, "page=Finance&section=Revenue");
    await expect(page.locator("#content")).toContainText(amount);
  };
  try {
    await open_business(page, "a@example.com");
    await add_application(page, "Alpha");
    await record(page, "Alpha", "revenue", "512.34", "2026-11-05");
    await prism.stop();
    backup("encrypt", prism.folder, at("archive"));
    // One changed byte is enough to refuse the whole backup.
    await cp(at("archive"), at("damaged"), { recursive: true });
    const inside = await readdir(at("damaged"), {
      recursive: true,
      withFileTypes: true,
    });
    const file = inside.find((entry) => entry.isFile());
    const place = join(file.parentPath, file.name);
    const bytes = await readFile(place);
    bytes[bytes.length >> 1] ^= 1;
    await writeFile(place, bytes);
    expect(() => backup("decrypt", at("damaged"), at("refused"))).toThrow();

    await prism.start();
    await page.reload();
    await record(page, "Alpha", "revenue", "76.54", "2026-11-06");
    await gross("76.54");
    await prism.stop();
    backup("decrypt", at("archive"), at("restored"));
    await prism.start(clock, at("restored"));
    await page.reload();
    await gross("512.34");
    await expect(page.locator("#content")).not.toContainText("76.54");
    // The restored books go on as before.
    await record(page, "Alpha", "revenue", "10.01", "2026-11-07");
    await gross("10.01");
  } finally {
    await prism.stop();
    await rm(folder, { recursive: true, force: true });
  }
});
