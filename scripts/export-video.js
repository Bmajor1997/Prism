// Optional offline conversion of the owner's own browser exports. No HTTP endpoint.
import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { extname, resolve } from "node:path";
const [input, output] = process.argv.slice(2);
if (
  !input ||
  !output ||
  ![".mp4", ".webm"].includes(extname(input).toLowerCase()) ||
  extname(output).toLowerCase() !== ".mp4"
)
  throw Error("Usage: node scripts/export-video.js prism.webm NEW.mp4");
const src = lstatSync(input);
if (!src.isFile() || src.size > 160 * 1024 ** 2)
  throw Error("Select a local Studio export under 160 MiB.");
const child = spawn(
  "ffmpeg",
  [
    "-hide_banner",
    "-nostdin",
    "-n",
    "-protocol_whitelist",
    "file",
    "-f",
    extname(input).toLowerCase() === ".webm" ? "matroska" : "mov",
    "-i",
    resolve(input),
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-t",
    "300",
    "-vf",
    "fps=30,format=yuv420p",
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-crf",
    "19",
    "-c:a",
    "aac",
    "-af",
    "loudnorm=I=-16:TP=-1.5:LRA=11",
    "-ar",
    "48000",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    resolve(output),
  ],
  { stdio: "inherit" },
);
child.on("error", () => {
  console.error(
    "FFmpeg could not start. Check that an FFmpeg build with libx264 and AAC is on PATH.",
  );
  process.exitCode = 1;
});
child.on("close", (code) => {
  process.exitCode = code ?? 1;
});
process.once("SIGINT", () => child.kill("SIGINT"));
