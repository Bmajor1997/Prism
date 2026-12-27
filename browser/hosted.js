// A whole hosted Prism for one test: its own process, its own folder of SQLite
// databases and its own accounts. Stopping and starting it keeps the folder, so
// a journey can prove what survives a restart.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";

const origin = "https://prism.example";
const port = Number(process.env.PRISM_TEST_PORT || 14312) + 2;
export const invite = "test-registration-invite";
export const password = "a-secure-test-password";

export async function start_hosted(clock) {
  const folder = await mkdtemp(join(tmpdir(), "prism-journey-"));
  const providers = join(folder, "providers.json");
  let child;
  const prism = {
    folder,
    /** What the stand-in providers answer from now on. */
    provide: (answers) => writeFile(providers, JSON.stringify(answers)),
    /** Every provider address Prism has called, in order. */
    calls: () =>
      readFile(providers + ".calls", "utf8").then(
        (text) => text.trim().split("\n"),
        () => [],
      ),
    /** Starts on its own folder, or on another one such as a restored backup. */
    async start(now = clock, data = folder) {
      child = spawn(process.execPath, ["server.js"], {
        env: {
          ...process.env,
          NODE_OPTIONS:
            "--import ./browser/clock.js --import ./browser/providers.js",
          PRISM_CLOCK: now,
          PRISM_PROVIDERS: providers,
          PRISM_MODE: "hosted",
          PRISM_ORIGIN: origin,
          PRISM_VAULT_KEY: "ab".repeat(32),
          PRISM_REGISTRATION_KEY: invite,
          PRISM_SOCIAL_PUBLISHING: "enabled",
          PRISM_DATA_DIR: data,
          PORT: String(port),
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      const local = "http://127.0.0.1:" + port + "/api/config";
      await expect
        .poll(
          () =>
            fetch(local).then(
              (r) => r.ok,
              () => false,
            ),
          {
            timeout: 10000,
          },
        )
        .toBe(true);
    },
    async stop() {
      if (child.exitCode !== null) return;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await gone;
    },
    async close() {
      await prism.stop();
      await rm(folder, { recursive: true, force: true });
    },
    /** A separate browser profile. Its secure address leads to this server. */
    async visitor(browser, options = {}) {
      const context = await browser.newContext({ baseURL: origin, ...options });
      await context.clock.install({ time: clock });
      // Playwright cannot read an uploaded file in WebKit, so it would forward an empty one. It can read bytes.
      if (browser.browserType().name() === "webkit")
        await context.addInitScript(() => {
          const { send } = XMLHttpRequest.prototype;
          XMLHttpRequest.prototype.send = function (body) {
            if (!(body instanceof File)) return send.call(this, body);
            body.arrayBuffer().then((bytes) => send.call(this, bytes));
          };
        });
      await context.route(origin + "/**", async (route) => {
        const url = new URL(route.request().url());
        const response = await route
          .fetch({
            url: "http://127.0.0.1:" + port + url.pathname + url.search,
            maxRedirects: 0,
          })
          .catch(() => null);
        if (response) await route.fulfill({ response });
        else await route.abort("connectionrefused");
      });
      // The provider's own consent page, where the owner allows or refuses.
      await context.route("https://accounts.google.com/**", (route) => {
        const asked = new URL(route.request().url()).searchParams;
        const back = (answer) =>
          asked.get("redirect_uri") +
          "?" +
          new URLSearchParams({ state: asked.get("state"), ...answer });
        const link = (name, answer) =>
          `<a href="${back(answer).replaceAll("&", "&amp;")}">${name}</a>`;
        return route.fulfill({
          contentType: "text/html",
          body:
            link("Allow", { code: "test-code" }) +
            link("Refuse", { error: "access_denied" }),
        });
      });
      return context.newPage();
    },
    /** A provider calling Prism, as RevenueCat does. */
    deliver: (path, authorization, event) =>
      fetch("http://127.0.0.1:" + port + path, {
        method: "POST",
        headers: { Authorization: authorization },
        body: JSON.stringify({ event }),
      }).then((r) => r.status),
  };
  await prism.provide({});
  await prism.start();
  return prism;
}

/** Fills in the account form and sends it. */
export async function account(page, action, values) {
  const form = page.locator("#account-form");
  await form.getByLabel("Action").selectOption(action);
  for (const [label, value] of Object.entries(values))
    await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByRole("button", { name: "Continue" }).click();
}

/** Creates a business, signs in and returns its recovery code. */
export async function open_business(page, email) {
  await page.goto("/");
  await account(page, "register", {
    Email: email,
    Password: password,
    "Registration key": invite,
  });
  const shown = page.locator("#recovery-result");
  await expect(shown).toContainText("shown once");
  const recovery = (await shown.textContent()).split(": ").at(-1);
  await sign_in(page, email);
  return recovery;
}

export async function sign_in(page, email, secret = password) {
  await account(page, "login", { Email: email, Password: secret });
  await expect(page.locator("#status")).toContainText("Local records loaded");
}

export async function open_section(page, hash) {
  await page.evaluate((h) => (location.hash = h), hash);
}

export async function add_application(page, name) {
  await open_section(page, "page=Home");
  await page.locator(".applications summary").click();
  await page.getByLabel("Application name").fill(name);
  await submit(
    page,
    page.locator("form[data-form=products]"),
    "Add Application",
  );
  await expect(
    page.locator(".products").getByRole("button", { name }),
  ).toBeVisible();
}

/** The number shown on one of the summary cards. */
export const card = (page, name) =>
  page.locator(".card:visible").filter({ hasText: name }).locator("strong");

/** Connects RevenueCat for one application and returns where it must call. */
export async function connect_revenuecat(page, product, app, secret) {
  await open_section(page, "page=Integrations&section=RevenueCat");
  const form = page.locator("#rc-form");
  await form.getByLabel("Product").selectOption({ label: product });
  await form.getByLabel("RevenueCat app ID").fill(app);
  await form.getByLabel("Webhook Authorization value").fill(secret);
  await form
    .getByRole("button", { name: "Save RevenueCat connection" })
    .click();
  const result = page.locator("#rc-result");
  await expect(result).toContainText("/webhooks/revenuecat/");
  return (await result.textContent()).match(
    /\/webhooks\/revenuecat\/[\w-]+/,
  )[0];
}

export async function record(page, product, kind, amount, date) {
  await open_section(page, "page=Finance&section=Revenue");
  const form = page.locator("form[data-form=entries]:visible");
  await form.getByLabel("Product").selectOption({ label: product });
  await form.getByLabel("Type").selectOption(kind);
  await form.getByLabel("Amount (USD)").fill(amount);
  await form.getByLabel("Date").fill(date);
  await submit(page, form, "Save record");
}

/** Sends a form and waits until the page has been drawn again with the result. */
export async function submit(page, form, name) {
  await form.evaluate((f) => (f.dataset.sent = "yes"));
  await form.getByRole("button", { name }).click();
  await expect(page.locator("[data-sent]")).toHaveCount(0);
  await expect(page.locator("#status")).toContainText("Changes saved");
}
