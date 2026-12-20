import { esc } from "./ui.js";
export function fitsLibrary(files, file) {
  if (files.get(file.name)?.file === file) return true;
  return (
    file.size +
      [...files.values()].reduce((sum, entry) => sum + entry.size, 0) <=
    128 * 1024 ** 2
  );
}
const sizes = { "9:16": [720, 1280], "16:9": [1280, 720], "1:1": [900, 900] };
const layers = ["image", "video", "text", "logo", "music", "voice"];
const lengthOf = (doc) =>
  Math.max(0, ...doc.clips.map((c) => c.start + c.duration));
const round = (n) => Math.round(n * 1000) / 1000;
const audio = (kind) => kind === "music" || kind === "voice";
const picture = (kind) => kind === "image" || kind === "logo";
const supported = (type) =>
  typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type);
export function splitClip(doc, i, at) {
  const c = doc.clips[i],
    duration = round(at - c.start);
  if (
    doc.clips.length >= 24 ||
    duration < 0.1 ||
    round(c.duration - duration) < 0.1
  )
    throw Error("Place the playhead inside the clip.");
  doc.clips.splice(
    i,
    1,
    { ...c, duration },
    {
      ...c,
      start: at,
      offset: round(c.offset + duration),
      duration: round(c.duration - duration),
    },
  );
}
export function mountEditor(root, projects, api) {
  if (!projects.length) {
    root.textContent =
      "Create a video project under Creative projects to begin.";
    return () => {};
  }
  const types = ["video/mp4", "video/webm"].filter(supported);
  root.innerHTML = `<div class="cut-controls"><label>Video project<select class="choose">${projects.map((p) => `<option>${esc(p.title)}</option>`).join("")}</select></label>
 <label>Aspect ratio<select class="ratio">${Object.keys(sizes)
   .map((s) => `<option>${s}</option>`)
   .join("")}</select></label>
 <label>Saved versions<select class="versions"></select></label><button class="restore">Restore as edit</button>
 <button class="undo">Undo</button><button class="redo">Redo</button></div>
 <p class="saved" role="status"></p><p class="failure" role="alert"></p>
 <div class="cut-grid"><section><h4>Local media</h4>
 <p>Files stay on this device. Only filenames and edits autosave. Reattach media after leaving Studio.</p>
 <label>Track<select class="kind">${layers.map((k) => `<option>${k}</option>`).join("")}</select></label>
 <label>Source file<input type="file" class="source" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,audio/*"></label>
 <button class="add">Add at playhead</button>
 <p>5 minutes · 24 clips · 128 MiB local media. Video is muted. Add audio separately.</p>
 <div class="library"></div>
 <button class="voice">Record voiceover</button><a hidden class="voicefile">Save recording</a>
 <p class="mic" role="status"></p></section>
 <div class="monitor"><canvas width="720" height="1280" aria-label="Video preview"></canvas>
 <input type="range" class="seek" aria-label="Playhead" min="0" max="0" value="0" step=".01">
 <div class="cut-controls"><button class="play">Preview</button><button disabled class="stop">Stop</button><output class="clock"></output></div></div>
 <section><h4>Clip properties</h4><div class="props"></div></section></div>
 <h4>Timeline</h4><div class="tracks"></div>
 <div class="cut-controls"><label>Export format<select class="format">${types.map((t) => `<option value="${t}">${t.slice(6).toUpperCase()}</option>`).join("")}</select></label><button class="render">Render video</button><progress aria-label="Render progress" value="0" max="1"></progress><a class="download" hidden>Download video</a></div>
 <p>Real-time browser export. Keep this tab visible. Verify playback and platform requirements before uploading.</p>`;
  const $ = (name) => root.querySelector("." + name);
  const audioType = ["audio/webm", "audio/mp4"].find(supported);
  let recorder, voiceURL, micTimer;
  function stopMic() {
    clearTimeout(micTimer);
    if (recorder?.state === "recording") recorder.stop();
    recorder?.stream.getTracks().forEach((t) => t.stop());
    recorder = null;
  }
  $("voice").onclick = async () => {
    if (recorder) {
      stopMic();
      return;
    }
    const marker = session;
    let stream;
    lock(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (stopped || marker !== session || document.hidden) {
        stream.getTracks().forEach((t) => t.stop());
        if (!stopped) lock(false);
        return;
      }
      recorder = new MediaRecorder(stream, { mimeType: audioType });
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (stopped || marker !== session) return;
        stopMic();
        lock(false);
        $("voice").textContent = "Record voiceover";
        const blob = new Blob(chunks, { type: audioType });
        if (!blob.size) {
          $("mic").textContent = "Recording empty. Please retry.";
          return;
        }
        if (voiceURL) URL.revokeObjectURL(voiceURL);
        voiceURL = URL.createObjectURL(blob);
        $("voicefile").href = voiceURL;
        $("voicefile").download =
          "voice-" + Date.now() + "." + audioType.slice(6);
        $("voicefile").hidden = false;
        $("mic").textContent =
          "Save the recording and import it on the voice track.";
      };
      recorder.start();
      micTimer = setTimeout(stopMic, 300000);
      $("mic").textContent = "Recording locally · five-minute limit";
      $("voice").textContent = "Finish recording";
      $("voice").disabled = false;
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      stopMic();
      $("mic").textContent =
        "Recording unavailable. Check microphone permission or import audio.";
      lock(false);
    }
  };
  let project,
    doc,
    version = 0,
    selected = -1,
    versions = [],
    undo = [],
    redo = [],
    files = new Map(),
    media = [],
    context,
    destination,
    frame,
    running = false,
    stopped = false,
    session = 0,
    recording,
    output,
    saving = Promise.resolve(),
    pending = 0,
    failed = false;
  const canvas = root.querySelector("canvas"),
    ctx = canvas.getContext("2d");
  const now = () => Number($("seek").value);
  function releaseOutput() {
    if (output) URL.revokeObjectURL(output);
    output = null;
    $("download").hidden = true;
    $("download").removeAttribute("href");
  }
  function pause() {
    cancelAnimationFrame(frame);
    running = false;
    for (const m of media) m?.pause?.();
  }
  function stop() {
    session++;
    pause();
    if (recording?.state === "recording") recording.stop();
    recording = null;
    lock(false);
  }
  function clear() {
    stop();
    releaseOutput();
    stopMic();
    if (voiceURL) URL.revokeObjectURL(voiceURL);
    $("voicefile").hidden = true;
    $("mic").textContent = "";
    $("source").value = "";
    for (const source of files.values()) {
      URL.revokeObjectURL(source.url);
      source.image?.close();
    }
    files.clear();
    media = [];
    context?.close();
    context = destination = null;
  }
  function lock(busy) {
    for (const element of root.querySelectorAll("button,input,select,textarea"))
      element.disabled = busy;
    $("voice").disabled =
      busy || !!pending || !audioType || !navigator.mediaDevices?.getUserMedia;
    if (!audioType || !navigator.mediaDevices?.getUserMedia)
      $("mic").textContent =
        "Recording not supported here. Import a voice file.";
    $("stop").disabled = !running;
    $("choose").disabled = busy || !!pending || failed;
    $("restore").title = failed
      ? "Save or reopen your changes before switching"
      : "";
    $("undo").disabled = busy || !undo.length;
    $("redo").disabled = busy || !redo.length;
    $("restore").disabled = busy || !versions.length;
    $("render").disabled =
      busy || !types.length || !canvas.captureStream || !doc?.clips.length;
    $("play").disabled = busy || !doc?.clips.length;
    $("source").disabled = busy || $("kind").value === "text";
  }
  function history() {
    $("versions").innerHTML = versions
      .map(
        (v) =>
          `<option>v${v.version} · ${esc(new Date(v.created).toLocaleString())}</option>`,
      )
      .join("");
  }
  function save() {
    const snapshot = structuredClone(doc),
      target = project;
    pending++;
    $("saved").textContent = "Saving timeline…";
    lock(running);
    saving = saving.then(async () => {
      try {
        const result = await api("studio/timeline", {
          ...snapshot,
          id: target.id,
          product: target.product,
          version,
        });
        version = result.version;
        versions.unshift({
          version,
          document: snapshot,
          created: new Date().toISOString(),
        });
        versions.length = Math.min(versions.length, 12);
        failed = false;
        if (!stopped) {
          history();
          $("saved").textContent =
            pending === 1 ? "Saved · v" + version : "Saving timeline…";
        }
      } catch {
        failed = true;
        if (!stopped)
          $("saved").textContent =
            "Unsaved changes. Check your connection or reopen the project if another editor saved a newer version.";
      } finally {
        pending--;
        if (!stopped) lock(running);
      }
    });
  }
  function edit(change, remember = true) {
    try {
      const next = structuredClone(doc);
      change(next);
      if (
        next.clips.length > 24 ||
        lengthOf(next) > 300 ||
        next.clips.some((c) => c.duration < 0.1)
      )
        throw Error("Check clip and timeline limits.");
      if (remember) {
        undo.push(doc);
        if (undo.length > 30) undo.shift();
        redo = [];
      }
      doc = next;
      $("failure").textContent = "";
      releaseOutput();
      refresh();
      save();
    } catch (e) {
      $("failure").textContent = e.message;
    }
  }
  function draw(t) {
    ctx.fillStyle = "#101116";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    $("clock").textContent =
      t.toFixed(2) + " / " + lengthOf(doc).toFixed(2) + " s";
    doc.clips.forEach((c, i) => {
      const m = media[i],
        pos = t - c.start;
      if (pos < 0 || pos >= c.duration) {
        m?.pause?.();
        return;
      }
      if (m?.play) {
        if (
          Math.abs(m.currentTime - pos - c.offset) > (running ? 0.18 : 0.01) &&
          !m.seeking
        )
          m.currentTime = pos + c.offset;
        const active = session;
        if (running && m.paused && !m.ended)
          m.play().catch(() => {
            if (active === session && running) {
              stop();
              $("failure").textContent =
                "Playback blocked. Check the source file and try again.";
            }
          });
      }
      ctx.save();
      if (c.fade)
        ctx.globalAlpha = Math.max(
          0,
          Math.min(1, pos * 3, (c.duration - pos) * 3),
        );
      if (c.kind === "text") {
        ctx.font = "600 42px sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = "white";
        ctx.strokeStyle = "black";
        ctx.lineWidth = 5;
        for (const [i, line] of c.text.split("\n").slice(0, 5).entries()) {
          const args = [
            line,
            canvas.width / 2,
            canvas.height * 0.7 + i * 50,
            canvas.width * 0.9,
          ];
          ctx.strokeText(...args);
          ctx.fillText(...args);
        }
      } else if (m && !audio(c.kind) && (m.width || m.readyState >= 2)) {
        const w = m.videoWidth || m.width,
          h = m.videoHeight || m.height;
        const logo = c.kind === "logo",
          scale =
            Math.min(canvas.width / w, canvas.height / h) * (logo ? 0.2 : 1);
        ctx.drawImage(
          m,
          logo ? 24 : (canvas.width - w * scale) / 2,
          logo ? 24 : (canvas.height - h * scale) / 2,
          w * scale,
          h * scale,
        );
      }
      ctx.restore();
    });
  }
  function props() {
    const c = doc.clips[selected];
    if (!c) {
      $("props").textContent = "Select a clip to edit it.";
      return;
    }
    const field = (name, label, max, min = 0) =>
      `<label>${label}<input data-key="${name}" type="number" step="0.01" min="${min}" max="${max}" value="${c[name]}" required></label>`;
    $("props").innerHTML =
      field("start", "Start (s)", 300) +
      field("duration", "Length (s)", 300, 0.1) +
      (audio(c.kind) || c.kind === "video"
        ? field("offset", "Trim in (s)", 3600)
        : "") +
      (audio(c.kind)
        ? field("volume", "Volume (0–1)", 1)
        : '<label><input data-key="fade" type="checkbox" ' +
          (c.fade ? "checked" : "") +
          "> Fade edges</label>") +
      (c.kind === "text"
        ? `<label>Caption<textarea data-key="text" maxlength="240">${esc(c.text)}</textarea></label>`
        : "") +
      '<button class="split">Split at playhead</button><button class="remove">Remove clip</button>';
    $("props").onchange = (e) => {
      const el = e.target;
      if (!el.reportValidity()) return;
      edit((d) => {
        d.clips[selected][el.dataset.key] =
          el.type === "checkbox"
            ? el.checked
            : el.type === "number"
              ? el.valueAsNumber
              : el.value;
      });
    };
    $("split").onclick = () => edit((d) => splitClip(d, selected, now()));
    $("remove").onclick = () => edit((d) => d.clips.splice(selected, 1));
  }
  function refresh() {
    const [w, h] = sizes[doc.ratio];
    canvas.width = w;
    canvas.height = h;
    $("ratio").value = doc.ratio;
    $("seek").max = lengthOf(doc);
    for (const m of media)
      if (m?.pause) {
        m.pause();
        m.removeAttribute("src");
        m.load();
      }
    if (context) {
      context.close();
      context = destination = null;
    }
    media = doc.clips.map((c) => {
      if (!c.name || !files.has(c.name)) return null;
      const source = files.get(c.name);
      if (picture(c.kind)) return source.image;
      const m = document.createElement(audio(c.kind) ? "audio" : "video");
      m.muted = !audio(c.kind);
      m.playsInline = true;
      m.preload = "auto";
      m.volume = c.volume;
      m.onloadeddata = m.onseeked = () => {
        if (!stopped && !running && media.includes(m)) draw(now());
      };
      // MediaRecorder may omit WebM duration. Seeking beyond the end of
      // this local blob lets Chromium discover it before clip validation.
      m.onloadedmetadata = () => {
        if (m.duration !== Infinity || !media.includes(m)) return;
        m.addEventListener(
          "seeked",
          () => {
            if (media.includes(m) && !running) m.currentTime = c.offset;
          },
          { once: true },
        );
        m.currentTime = 1e7;
      };
      m.src = source.url;
      return m;
    });
    $("tracks").innerHTML =
      doc.clips
        .map(
          (c, i) =>
            `<button data-index="${i}" aria-pressed="${i === selected}">${esc(c.kind)} · ${esc(c.name || c.text)}<br>${c.start}s → ${round(c.start + c.duration)}s ${c.name && !media[i] ? "· Reattach" : ""}</button>`,
        )
        .join("") || "<p>Choose a track and add your first clip.</p>";
    $("library").replaceChildren();
    for (const name of files.keys()) {
      const b = document.createElement("button");
      b.textContent = "Unload " + name;
      b.onclick = () => {
        files.get(name).image?.close();
        URL.revokeObjectURL(files.get(name).url);
        files.delete(name);
        releaseOutput();
        refresh();
      };
      $("library").append(b);
    }
    props();
    draw(now());
    lock(false);
  }
  $("tracks").onclick = (e) => {
    const b = e.target.closest("button");
    if (b) {
      selected = Number(b.dataset.index);
      $("seek").value = doc.clips[selected].start;
      refresh();
    }
  };
  $("seek").oninput = () => draw(now());
  $("ratio").onchange = () =>
    edit((d) => {
      d.ratio = $("ratio").value;
    });
  $("kind").onchange = () => lock(false);
  $("undo").onclick = () => {
    redo.push(doc);
    const previous = undo.pop();
    edit((d) => Object.assign(d, previous), false);
  };
  $("redo").onclick = () => {
    undo.push(doc);
    const next = redo.pop();
    edit((d) => Object.assign(d, next), false);
  };
  $("restore").onclick = () =>
    edit((d) =>
      Object.assign(
        d,
        structuredClone(versions[$("versions").selectedIndex].document),
      ),
    );
  $("add").onclick = async () => {
    const kind = $("kind").value,
      file = $("source").files[0];
    const marker = session;
    let name = "";
    try {
      if (kind !== "text") {
        if (
          !file ||
          file.name.length > 128 ||
          !file.size ||
          !fitsLibrary(files, file)
        )
          throw Error("Choose a file within the library limits.");
        const type = picture(kind) ? "image" : audio(kind) ? "audio" : "video";
        if (
          (!file.type.startsWith(type + "/") &&
            !(
              type === "audio" &&
              ["video/webm", "video/mp4"].includes(file.type)
            )) ||
          (type === "image" &&
            !["image/png", "image/jpeg", "image/webp"].includes(file.type))
        )
          throw Error("Choose a matching file type.");
        name = file.name;
        const existing = files.get(name);
        if (existing && existing.file !== file)
          throw Error("Unload or rename the previous file first.");
        if (
          doc.clips.some(
            (c) =>
              c.name === name &&
              (audio(c.kind) !== audio(kind) ||
                picture(c.kind) !== picture(kind)),
          )
        )
          throw Error("Track type does not match.");
        const source = { file, size: file.size };
        if (!existing && type === "image") {
          source.image = await createImageBitmap(file);
          const pixels = source.image.width * source.image.height;
          const used = [...files.values()].reduce(
            (sum, f) => sum + (f.image ? f.image.width * f.image.height : 0),
            0,
          );
          if (pixels > 16000000 || pixels + used > 32000000) {
            source.image.close();
            throw Error(
              "Use at most 16 megapixels per image and 32 across the library.",
            );
          }
        }
        if (stopped || marker !== session) {
          source.image?.close();
          return;
        }
        if (!existing) {
          files.set(name, { ...source, url: URL.createObjectURL(file) });
          if (doc.clips.some((c) => c.name === name)) {
            refresh();
            $("failure").textContent = "";
            return;
          }
        }
      }
      selected = doc.clips.length;
      edit((d) =>
        d.clips.push({
          name,
          kind,
          start: now(),
          offset: 0,
          duration: 3,
          text: kind === "text" ? "Caption" : "",
          volume: 1,
          fade: false,
        }),
      );
    } catch (e) {
      $("failure").textContent = e.message;
    }
  };
  async function play(render) {
    const marker = ++session;
    let stream;
    try {
      $("failure").textContent = "";
      if (
        doc.clips.some(
          (c, i) =>
            c.name &&
            (!media[i] ||
              media[i].error ||
              (media[i].play &&
                (!Number.isFinite(media[i].duration) ||
                  media[i].duration + 0.01 < c.offset + c.duration))),
        )
      )
        throw Error(
          "Reattach missing sources, wait for loading or trim clips to fit their files.",
        );
      running = true;
      lock(true);
      const start = render || now() >= lengthOf(doc) ? 0 : now();
      $("seek").value = start;
      if (doc.clips.some((c) => audio(c.kind))) {
        if (!context) {
          context = new AudioContext();
          destination = context.createMediaStreamDestination();
        }
        await context.resume();
        if (marker !== session) return;
        doc.clips.forEach((c, i) => {
          if (!audio(c.kind) || media[i].connected) return;
          const source = context.createMediaElementSource(media[i]);
          const gain = context.createGain();
          gain.gain.value = c.volume;
          media[i].volume = 1;
          source.connect(gain);
          gain.connect(context.destination);
          gain.connect(destination);
          media[i].connected = true;
        });
      }
      if (render) {
        releaseOutput();
        stream = canvas.captureStream(30);
        if (destination && doc.clips.some((c) => audio(c.kind)))
          stream.addTrack(destination.stream.getAudioTracks()[0].clone());
        const type = $("format").value;
        const chunks = [];
        let bytes = 0;
        recording = new MediaRecorder(stream, {
          mimeType: type,
          videoBitsPerSecond: 3000000,
        });
        recording.ondataavailable = (e) => {
          bytes += e.data.size;
          if (bytes > 160 * 1024 ** 2) {
            stop();
            $("failure").textContent = "Render exceeded memory limit.";
          } else chunks.push(e.data);
        };
        recording.onerror = () => {
          stop();
          $("failure").textContent = "Encoding failed. Try another format.";
        };
        recording.onstop = () => {
          stream.getTracks().forEach((track) => track.stop());
          if (marker === session) lock(false);
          if (marker !== session) return;
          if (!bytes) {
            $("failure").textContent =
              "No video produced. Try a different format.";
            return;
          }
          output = URL.createObjectURL(new Blob(chunks, { type }));
          $("download").href = output;
          $("download").download = "prism." + type.slice(6);
          $("download").hidden = false;
        };
        recording.start(500);
      }
      draw(start);
      const begin = performance.now();
      const update = () => {
        if (marker !== session) return;
        const t = Math.min(
          start + (performance.now() - begin) / 1000,
          lengthOf(doc),
        );
        $("seek").value = t;
        draw(t);
        if (render)
          $("render").parentElement.querySelector("progress").value =
            t / lengthOf(doc);
        if (t >= lengthOf(doc)) {
          pause();
          if (render) recording.stop();
          else lock(false);
        } else frame = requestAnimationFrame(update);
      };
      update();
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      stop();
      $("failure").textContent = e.message;
    }
  }
  $("stop").onclick = () => {
    stop();
    $("failure").textContent = "Stopped. No new export was saved.";
  };
  $("play").onclick = () => play(false);
  $("render").onclick = () => play(true);
  $("choose").onchange = async () => {
    clear();
    lock(true);
    project = projects[$("choose").selectedIndex];
    selected = -1;
    versions = [];
    history();
    doc = { ratio: "9:16", clips: [] };
    $("failure").textContent = "";
    $("props").replaceChildren();
    $("tracks").replaceChildren();
    $("library").replaceChildren();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    undo = [];
    redo = [];
    $("seek").value = 0;
    $("saved").textContent = "Loading timeline…";
    try {
      versions = await api(
        "studio/timeline?" +
          new URLSearchParams({ id: project.id, product: project.product }),
      );
      if (stopped) return;
      doc = versions[0]?.document || { ratio: "9:16", clips: [] };
      version = versions[0]?.version || 0;
      $("saved").textContent = version
        ? "Saved · v" + version
        : "New timeline · edits autosave";
      history();
      refresh();
    } catch {
      $("failure").textContent =
        "Timeline unavailable. Reopen Video production to retry.";
      $("choose").disabled = false;
    }
  };
  const visibility = () => {
    if (document.hidden) stopMic();
    if (document.hidden && running) $("stop").click();
  };
  document.addEventListener("visibilitychange", visibility);
  $("choose").onchange();
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", visibility);
    clear();
  };
}
