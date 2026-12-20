// ZIP STORE with fixed ASCII filenames. Preserve encoded video bytes.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function fields(...values) {
  const out = [];
  for (const [n, width] of values)
    for (let i = 0; i < width; i++) out.push((n >>> (8 * i)) & 255);
  return Uint8Array.from(out);
}
export async function archive(files) {
  const entries = [],
    directory = [];
  let offset = 0;
  for (const [name, blob] of Object.entries(files)) {
    let crc = -1;
    for await (const chunk of blob.stream()) {
      for (let i = 0; i < chunk.length; i++)
        crc = (crc >>> 8) ^ crcTable[(crc ^ chunk[i]) & 255];
    }
    const header = fields(
      [20, 2],
      [0, 6],
      [33, 2],
      [~crc, 4],
      [blob.size, 4],
      [blob.size, 4],
      [name.length, 2],
      [0, 2],
    );
    entries.push(fields([0x04034b50, 4]), header, name, blob);
    directory.push(
      fields([0x02014b50, 4], [20, 2]),
      header,
      fields([0, 10], [offset, 4]),
      name,
    );
    offset += 30 + name.length + blob.size;
  }
  const index = new Blob(directory);
  const count = Object.keys(files).length;
  return new Blob(
    [
      ...entries,
      index,
      fields(
        [0x06054b50, 4],
        [0, 4],
        [count, 2],
        [count, 2],
        [index.size, 4],
        [offset, 4],
        [0, 2],
      ),
    ],
    { type: "application/zip" },
  );
}
async function validate(file) {
  if (
    !file.size ||
    file.size > 100 * 1024 ** 2 ||
    !file.name.toLowerCase().endsWith(".mp4") ||
    (await file.slice(4, 8).text()) !== "ftyp"
  )
    throw Error("Choose an MP4 up to 100 MiB.");
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(Error("Video inspection timed out.")),
        10000,
      );
      video.onloadedmetadata = resolve;
      video.onerror = () =>
        reject(Error("Cannot read this video. Try an H.264 MP4."));
      video.src = url;
    });
    if (
      !video.videoWidth ||
      video.videoWidth >= video.videoHeight ||
      !(video.duration > 0 && video.duration <= 180)
    )
      throw Error("Use a portrait video up to three minutes for this package.");
  } finally {
    clearTimeout(timer);
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
export async function download(button, record, api) {
  const input = button.closest("details").querySelector("input");
  const file = input.files[0];
  if (file) await validate(file);
  const { id, product, updated, platform, status, scheduled, title, body } =
    record;
  const destination = {
    youtube: "YouTube Studio · Create → Upload videos",
    instagram: "Instagram · Create → Reel",
    tiktok: "TikTok · Upload",
  }[platform];
  if (
    platform === "youtube" &&
    (title.length > 100 || /[<>]/.test(title + body))
  )
    throw Error(
      "Revise YouTube copy and approve again. Use a title of up to 100 characters and remove angle brackets.",
    );
  if (platform !== "youtube" && body.length > 2200)
    throw Error(
      "Shorten this package’s caption to 2,200 characters and approve again.",
    );
  const files = {
    "copy.txt": new Blob([body]),
    "title.txt": new Blob([title]),
    "plan.json": new Blob([
      JSON.stringify(
        { ...record, publication: "manual only", mediaApproved: false },
        null,
        2,
      ),
    ]),
    "README.txt": new Blob([
      destination,
      "\nPlanned UTC time: ",
      scheduled || "unscheduled",
      "\nNo upload or scheduling has occurred. Confirm the latest approval in Prism. Review the video, rights, account, visibility, caption and platform limits before manually publishing.",
    ]),
  };
  if (file) files["video.mp4"] = file;
  const zip = await archive(files);
  const current = await api("handoff", {
    id,
    product,
    updated,
    platform,
    status,
    scheduled,
  }).catch(() => {
    throw Error("Refresh and verify approval or sign in again.");
  });
  if (
    !button.isConnected ||
    input.files[0] !== file ||
    current.title !== title ||
    current.body !== body ||
    current.campaign !== record.campaign
  )
    throw Error("Selection changed. Review again.");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(zip);
  a.download = "prism-" + platform + ".zip";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
