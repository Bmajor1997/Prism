import { test, expect } from "@playwright/test";
import { workspace } from "./fixture.js";
import sharp from "sharp";
import { readFile } from "node:fs/promises";
test("local timeline imports, edits, previews, cancels and renders playable media", async ({
  page,
}, info) => {
  const state = workspace();
  await page.route("**/api/state", (r) => r.fulfill({ json: state }));
  const versions = [];
  await page.route("**/api/studio/timeline*", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: versions });
    const { ratio, clips, version } = r.request().postDataJSON();
    versions.unshift({
      document: { ratio, clips },
      version: version + 1,
      created: "2026-06-01T00:00:00Z",
    });
    return r.fulfill({ json: { version: version + 1 } });
  });
  await page.goto(
    "/#page=Marketing&section=Marketing+Studio&tool=Video+production&product=relish",
  );
  await page.click("#login");
  const editor = page.locator("#cut");
  await expect(editor).toContainText("edits autosave");
  const file = await sharp({
    create: { width: 200, height: 360, channels: 3, background: "#35265c" },
  })
    .png()
    .toBuffer();
  await editor
    .locator(".source")
    .setInputFiles({ name: "studio.png", mimeType: "image/png", buffer: file });
  await editor.locator(".add").click();
  await expect(editor).toContainText("Saved · v1");
  await editor.locator(".kind").selectOption("text");
  await editor.locator(".add").click();
  await editor.locator("textarea").fill("Summer release");
  await editor.locator("textarea").blur();
  await expect(editor).toContainText("Saved · v3");
  await editor.locator(".play").click();
  await expect(editor.locator("textarea")).toBeDisabled();
  await editor.locator(".stop").click();
  await expect(editor.locator("textarea")).toBeEnabled();
  await editor.locator(".seek").focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await editor.locator(".seek").evaluate((e) => {
    e.value = 1;
    e.dispatchEvent(new Event("input"));
  });
  await editor.locator(".split").click();
  await expect(editor.locator(".tracks button")).toHaveCount(3);
  await editor.locator(".undo").click();
  await expect(editor.locator(".tracks button")).toHaveCount(2);
  await editor.locator(".redo").click();
  await expect(editor).toContainText("Saved · v6");
  // A short generated PCM tone exercises a real audio track without microphone access.
  const wav = Buffer.alloc(44 + 4 * 8000 * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 44; i < wav.length; i += 2)
    wav.writeInt16LE(Math.round(1200 * Math.sin(i * 0.12)), i);
  await editor.locator(".seek").focus();
  await page.keyboard.press("Home");
  await editor.locator(".kind").selectOption("music");
  await editor
    .locator(".source")
    .setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer: wav });
  await editor.locator(".add").click();
  await expect(editor).toContainText("Saved · v7");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: info.outputPath("timeline.png"),
    fullPage: true,
  });
  await editor.locator(".play").click();
  await editor.locator(".stop").click();
  await editor.locator(".render").click();
  await editor.locator(".stop").click();
  await expect(editor.locator(".download")).toBeHidden();
  await editor.locator(".render").click();
  await expect(editor.locator(".download")).toBeVisible({ timeout: 9000 });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    editor.locator(".download").click(),
  ]);
  const bytes = await readFile(await download.path());
  expect(bytes.length).toBeGreaterThan(800);
  if (download.suggestedFilename().endsWith(".mp4"))
    expect(bytes.subarray(4, 8).toString()).toBe("ftyp");
  else expect(bytes.readUInt32BE()).toBe(0x1a45dfa3);
  await download.saveAs(info.outputPath(download.suggestedFilename()));
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const target = audio.createMediaStreamDestination();
      tone.connect(target);
      tone.start();
      return target.stream;
    };
  });
  await editor.locator(".voice").click();
  await expect(editor.locator(".voice")).toHaveText("Finish recording");
  await page.waitForTimeout(1300);
  await editor.locator(".voice").click();
  const saved = page.waitForEvent("download");
  await editor.locator(".voicefile").click();
  const recording = await saved;
  await editor.locator(".kind").selectOption("voice");
  await editor
    .locator(".source")
    .setInputFiles({
      name: recording.suggestedFilename(),
      mimeType: recording.suggestedFilename().endsWith(".webm")
        ? "video/webm"
        : "audio/mp4",
      buffer: await readFile(await recording.path()),
    });
  await editor.locator(".add").click();
  await editor.locator('[data-key="duration"]').fill("0.5");
  await editor.locator('[data-key="duration"]').blur();
  await expect(editor).toContainText("Saved · v9");
  await expect(async () => {
    await editor.locator(".play").click();
    await expect(editor.locator(".play")).toBeDisabled({ timeout: 300 });
  }).toPass({ timeout: 5000 });
  await editor.locator(".stop").click();
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  await page.locator("#tools").getByText("Brand kits").click();
  await page.locator("#tools").getByText("Video production").click();
  await expect(editor).toContainText("Reattach");
  await editor.locator(".play").click();
  await expect(editor.locator(".failure")).toContainText("Reattach missing");
});
