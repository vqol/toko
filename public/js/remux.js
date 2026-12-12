import { $, formatBytes, formatDuration, formatEta, saveBlob, toast } from "./util.js";
import { settings, log } from "./settings.js";

const FFMPEG = "https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/esm";
const UTIL = "https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm";
const CORE = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm";

const AUDIO_OUT = new Set(["m4a", "mp3"]);
const FASTSTART = new Set(["mp4", "mov", "m4a", "m4v"]);
// browsers give wasm about 2-4 gb, and the file lives in memory twice.
const SIZE_WARNING = 1.2 * 1024 * 1024 * 1024;

const state = {
  file: null,
  meta: null, // { width, height, duration, isVideo }
  crop: null, // { x, y, w, h } in source pixels
  running: false,
  cancelled: false,
  ffmpeg: null,
  loading: null,
};

const els = {};

// ---------- ffmpeg ----------

async function loadFfmpeg() {
  if (state.ffmpeg) return state.ffmpeg;
  if (state.loading) return state.loading;
  state.loading = (async () => {
    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([import(`${FFMPEG}/index.js`), import(`${UTIL}/index.js`)]);
    const [coreURL, wasmURL] = await Promise.all([
      toBlobURL(`${CORE}/ffmpeg-core.js`, "text/javascript"),
      toBlobURL(`${CORE}/ffmpeg-core.wasm`, "application/wasm"),
    ]);
    const ffmpeg = new FFmpeg();
    // the worker must come from this origin, so wrap the cdn one in a blob.
    const worker = URL.createObjectURL(new Blob([`import "${FFMPEG}/worker.js";`], { type: "text/javascript" }));
    // a worker that fails to start never answers, so don't wait forever.
    let timer;
    try {
      await Promise.race([
        ffmpeg.load({ coreURL, wasmURL, classWorkerURL: worker }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("the converter didn't start")), 30000);
        }),
      ]);
    } catch (error) {
      ffmpeg.terminate();
      throw error;
    } finally {
      clearTimeout(timer);
      URL.revokeObjectURL(worker);
    }
    state.ffmpeg = ffmpeg;
    return ffmpeg;
  })();
  try {
    return await state.loading;
  } catch (error) {
    throw new Error(`couldn't load the converter. check your connection and try again. (${error?.message || error})`);
  } finally {
    state.loading = null;
  }
}

function splitName(name) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { base: name || "file", ext: "" };
  return { base: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

// build the ffmpeg command for the chosen options. returns a list of
// attempts: a fast stream copy first when possible, then a re-encode.
function plan(file, meta, options) {
  const { base, ext: inputExt } = splitName(file.name);
  const inExt = /^[a-z0-9]{1,5}$/.test(inputExt) ? inputExt : "bin";
  let outExt = options.format === "keep" ? inExt : options.format;
  if (outExt === "bin") outExt = meta.isVideo ? "mp4" : "m4a";
  const input = `input.${inExt}`;
  const output = `output.${outExt}`;
  const audioOnly = AUDIO_OUT.has(outExt) || !meta.isVideo;
  const faststart = FASTSTART.has(outExt) ? ["-movflags", "+faststart"] : [];
  const duration = meta.duration || 0;

  let audioKbps = outExt === "mp3" ? 192 : 160;
  let videoBps = 0;
  if (options.targetMB) {
    if (!duration) throw new Error("couldn't read this file's length, so a target size can't be calculated.");
    const totalBps = (options.targetMB * 1024 * 1024 * 8 * 0.95) / duration;
    if (audioOnly) {
      audioKbps = Math.max(32, Math.min(320, Math.floor(totalBps / 1000)));
    } else {
      audioKbps = totalBps < 600_000 ? 64 : 128;
      videoBps = Math.floor(totalBps - audioKbps * 1000);
      if (videoBps < 60_000) throw new Error("that target is too small for a video this long. try a bigger size.");
    }
  }

  const attempts = [];
  const audioCodec = outExt === "mp3" ? ["-c:a", "libmp3lame"] : outExt === "webm" ? ["-c:a", "libopus"] : ["-c:a", "aac"];

  if (audioOnly) {
    const copyable = !options.targetMB && options.format === "keep";
    if (copyable) attempts.push(["-i", input, "-map", "0:a?", "-c", "copy", ...faststart, output]);
    attempts.push(["-i", input, "-vn", "-map", "0:a:0", ...audioCodec, "-b:a", `${audioKbps}k`, ...faststart, output]);
    return { attempts, output, name: `${base} (toko).${outExt}`, reencode: !copyable };
  }

  const needsEncode = Boolean(options.crop || options.targetMB);
  if (!needsEncode) {
    // fix timestamps and container problems without touching quality.
    attempts.push(["-fflags", "+genpts+igndts", "-err_detect", "ignore_err", "-i", input, "-map", "0:v?", "-map", "0:a?", "-c", "copy", ...faststart, output]);
  }
  const video = outExt === "webm"
    ? ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"];
  const rate = videoBps
    ? ["-b:v", String(videoBps), "-maxrate", String(Math.floor(videoBps * 1.2)), "-bufsize", String(videoBps * 2)]
    : outExt === "webm" ? ["-b:v", "0", "-crf", "33"] : ["-crf", "23"];
  const filter = options.crop ? ["-vf", `crop=${options.crop.w}:${options.crop.h}:${options.crop.x}:${options.crop.y}`] : [];
  attempts.push(["-i", input, "-map", "0:v:0?", "-map", "0:a:0?", ...filter, ...video, ...rate, ...audioCodec, "-b:a", `${audioKbps}k`, ...faststart, output]);
  return { attempts, output, name: `${base} (toko).${outExt}`, reencode: needsEncode };
}

async function run(file, meta, options, onProgress) {
  const job = plan(file, meta, options);
  const ffmpeg = await loadFfmpeg();
  const input = job.attempts[0][job.attempts[0].indexOf("-i") + 1];
  const logs = [];
  const onLog = ({ message }) => {
    logs.push(message);
    if (logs.length > 60) logs.shift();
    if (settings.debug) console.log("[ffmpeg]", message);
    const time = message.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (time && meta.duration) {
      const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
      onProgress(Math.min(0.99, seconds / meta.duration));
    }
  };
  ffmpeg.on("log", onLog);
  try {
    onProgress(-1, "reading file…");
    await ffmpeg.writeFile(input, new Uint8Array(await file.arrayBuffer()));
    for (let i = 0; i < job.attempts.length; i += 1) {
      const args = job.attempts[i];
      log("ffmpeg", args.join(" "));
      onProgress(0, i === 0 ? null : "fast mode didn't work for this file, re-encoding…");
      const code = await ffmpeg.exec(args);
      if (code === 0) {
        const data = await ffmpeg.readFile(job.output);
        if (data?.byteLength) return { blob: new Blob([data], { type: "application/octet-stream" }), name: job.name };
      }
      await ffmpeg.deleteFile(job.output).catch(() => {});
    }
    const last = logs.filter((line) => /error|invalid|could not|not supported|unknown/i.test(line)).slice(-3).join(" · ");
    throw new Error(`the converter couldn't process this file.${last ? ` (${last})` : ""}`);
  } finally {
    ffmpeg.off("log", onLog);
    await ffmpeg.deleteFile(input).catch(() => {});
    await ffmpeg.deleteFile(job.output).catch(() => {});
  }
}

// ---------- file selection ----------

function readMeta(file) {
  return new Promise((resolve) => {
    const isVideoType = file.type.startsWith("video/") || /\.(mkv|mov|mp4|m4v|webm|avi|flv|ts)$/i.test(file.name);
    const el = document.createElement(isVideoType ? "video" : "audio");
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = (meta) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(meta);
    };
    el.preload = "metadata";
    el.muted = true;
    el.onloadedmetadata = () => {
      const width = el.videoWidth || 0;
      const height = el.videoHeight || 0;
      done({ isVideo: isVideoType || width > 0, width, height, duration: Number.isFinite(el.duration) ? el.duration : 0 });
    };
    // formats the browser can't play still convert fine; we just know less.
    el.onerror = () => done({ isVideo: isVideoType, width: 0, height: 0, duration: 0 });
    setTimeout(() => done({ isVideo: isVideoType, width: 0, height: 0, duration: 0 }), 8000);
    el.src = url;
  });
}

async function selectFile(file) {
  if (!file) return;
  if (state.running) {
    toast("wait for the current file to finish, or cancel it first.");
    return;
  }
  state.file = file;
  state.crop = null;
  state.meta = await readMeta(file);
  if (state.file !== file) return;
  els.start.hidden = true;
  els.panel.hidden = false;
  els.msg.textContent = "";
  els.msg.className = "dl-msg";
  els.name.textContent = file.name;
  const bits = [formatBytes(file.size)];
  if (state.meta.width) bits.push(`${state.meta.width}×${state.meta.height}`);
  if (state.meta.duration) bits.push(formatDuration(state.meta.duration));
  bits.push(file.type || "unknown type");
  els.info.textContent = bits.join(" · ");
  if (file.size > SIZE_WARNING) {
    els.msg.textContent = "this file is very large. your browser may run out of memory while processing it.";
    els.msg.className = "dl-msg error";
  }
  updateOptions();
}

function updateOptions() {
  const format = els.format.value;
  const canCrop = state.meta?.isVideo && state.meta.width > 0 && !AUDIO_OUT.has(format);
  els.cropRow.hidden = !canCrop;
  if (!canCrop) state.crop = null;
  els.cropDesc.textContent = state.crop ? `${state.crop.w}×${state.crop.h} from ${state.crop.x},${state.crop.y}` : "keep the full frame.";
  els.cropClear.hidden = !state.crop;
  els.size.disabled = !els.compress.checked;

  const encode = Boolean(state.crop || els.compress.checked || AUDIO_OUT.has(format) || (!state.meta?.isVideo && format !== "keep"));
  els.mode.textContent = encode
    ? "re-encodes the file. this can take a while for long videos."
    : "fast: repackages without re-encoding, no quality loss.";
}

// ---------- crop ----------

const crop = { ratio: null, box: null, drag: null };

function videoRect() {
  const video = els.cropVideo;
  return { w: video.clientWidth, h: video.clientHeight };
}

function setBox(x, y, w, h) {
  const { w: maxW, h: maxH } = videoRect();
  w = Math.max(24, Math.min(w, maxW));
  h = Math.max(24, Math.min(h, maxH));
  x = Math.max(0, Math.min(x, maxW - w));
  y = Math.max(0, Math.min(y, maxH - h));
  crop.box = { x, y, w, h };
  Object.assign(els.cropBox.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  const source = toSource(crop.box);
  els.cropSize.textContent = `${source.w}×${source.h}`;
}

function toSource(box) {
  const { w, h } = videoRect();
  const sx = state.meta.width / w;
  const sy = state.meta.height / h;
  const even = (value) => Math.max(0, Math.floor(value / 2) * 2);
  const out = { x: even(box.x * sx), y: even(box.y * sy), w: even(box.w * sx), h: even(box.h * sy) };
  out.w = Math.min(out.w, even(state.meta.width - out.x));
  out.h = Math.min(out.h, even(state.meta.height - out.y));
  return out;
}

function fitRatio(ratio) {
  const { w: maxW, h: maxH } = videoRect();
  let w = maxW * 0.9;
  let h = maxH * 0.9;
  if (ratio) {
    // ratio is in source pixels; convert to on-screen proportions.
    const screenRatio = ratio * (state.meta.height / state.meta.width) * (maxW / maxH);
    if (w / h > screenRatio) w = h * screenRatio;
    else h = w / screenRatio;
  }
  setBox((maxW - w) / 2, (maxH - h) / 2, w, h);
}

function openCrop() {
  const url = URL.createObjectURL(state.file);
  const video = els.cropVideo;
  video.onloadeddata = () => {
    requestAnimationFrame(() => {
      if (state.crop) {
        const { w, h } = videoRect();
        const sx = w / state.meta.width;
        const sy = h / state.meta.height;
        setBox(state.crop.x * sx, state.crop.y * sy, state.crop.w * sx, state.crop.h * sy);
      } else {
        fitRatio(crop.ratio);
      }
    });
  };
  video.src = url;
  video.currentTime = 0.1;
  els.cropDialog.showModal();
  els.cropDialog.addEventListener("close", () => {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }, { once: true });
}

function startDrag(event) {
  const handle = event.target.closest("[data-handle]")?.dataset.handle || "move";
  event.preventDefault();
  els.cropBox.setPointerCapture(event.pointerId);
  crop.drag = { handle, x: event.clientX, y: event.clientY, box: { ...crop.box } };
}

function moveDrag(event) {
  if (!crop.drag) return;
  const { handle, box } = crop.drag;
  const dx = event.clientX - crop.drag.x;
  const dy = event.clientY - crop.drag.y;
  let { x, y, w, h } = box;
  if (handle === "move") {
    setBox(x + dx, y + dy, w, h);
    return;
  }
  if (handle.includes("e")) w = box.w + dx;
  if (handle.includes("s")) h = box.h + dy;
  if (handle.includes("w")) w = box.w - dx;
  if (handle.includes("n")) h = box.h - dy;
  if (crop.ratio) {
    const { w: maxW, h: maxH } = videoRect();
    const screenRatio = crop.ratio * (state.meta.height / state.meta.width) * (maxW / maxH);
    if (Math.abs(dx) > Math.abs(dy)) h = w / screenRatio;
    else w = h * screenRatio;
  }
  w = Math.max(24, w);
  h = Math.max(24, h);
  if (handle.includes("w")) x = box.x + box.w - w;
  if (handle.includes("n")) y = box.y + box.h - h;
  const { w: maxW, h: maxH } = videoRect();
  if (x < 0 || y < 0 || x + w > maxW || y + h > maxH) {
    if (crop.ratio) return; // keep the ratio rather than squashing it.
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
  }
  setBox(x, y, w, h);
}

function endDrag() {
  crop.drag = null;
}

// ---------- running ----------

async function process() {
  if (!state.file || state.running) return;
  const options = {
    format: els.format.value,
    crop: state.crop,
    targetMB: els.compress.checked ? Number(els.size.value) : null,
  };
  if (options.targetMB !== null && !(options.targetMB > 0)) {
    toast("enter a target size in megabytes.", { type: "error" });
    els.size.focus();
    return;
  }

  state.running = true;
  els.go.disabled = true;
  els.status.hidden = false;
  els.msg.textContent = "";
  els.msg.className = "dl-msg";
  const fill = els.bar.firstElementChild;
  els.bar.classList.add("indeterminate");
  els.text.textContent = state.ffmpeg ? "starting…" : "loading the converter (about 30 mb, only the first time)…";
  let started = 0;

  try {
    const { blob, name } = await run(state.file, state.meta, options, (fraction, note) => {
      if (note) els.text.textContent = note;
      if (fraction < 0) return;
      if (!started) started = performance.now();
      if (fraction > 0) {
        els.bar.classList.remove("indeterminate");
        fill.style.width = `${(fraction * 100).toFixed(1)}%`;
        const elapsed = (performance.now() - started) / 1000;
        const eta = elapsed > 1 ? formatEta((elapsed / fraction) * (1 - fraction)) : "";
        els.text.textContent = `processing… ${Math.round(fraction * 100)}%${eta ? ` · ${eta} left` : ""}`;
      } else if (!note) {
        els.text.textContent = "processing…";
      }
    });
    saveBlob(blob, name);
    els.msg.textContent = `done: ${name} (${formatBytes(blob.size)})`;
    els.msg.className = "dl-msg ok";
  } catch (error) {
    if (state.cancelled) {
      els.msg.textContent = "cancelled.";
    } else {
      els.msg.textContent = error?.message || "something went wrong.";
      els.msg.className = "dl-msg error";
      log("remux failed", error);
    }
  } finally {
    state.running = false;
    state.cancelled = false;
    els.go.disabled = false;
    els.status.hidden = true;
    fill.style.width = "0";
  }
}

function cancel() {
  if (!state.running) return;
  state.cancelled = true;
  // terminating is the only way to stop ffmpeg.wasm; it reloads next time.
  try {
    state.ffmpeg?.terminate();
  } catch {
    // already gone.
  }
  state.ffmpeg = null;
}

// ---------- setup ----------

export function initRemux() {
  Object.assign(els, {
    start: $("#remuxStart"),
    drop: $("#remuxDrop"),
    file: $("#remuxFile"),
    panel: $("#remuxPanel"),
    name: $("#remuxName"),
    info: $("#remuxInfo"),
    format: $("#remuxFormat"),
    cropRow: $("#remuxCropRow"),
    cropDesc: $("#remuxCropDesc"),
    cropBtn: $("#remuxCropBtn"),
    cropClear: $("#remuxCropClear"),
    compress: $("#remuxCompress"),
    size: $("#remuxSize"),
    go: $("#remuxGo"),
    mode: $("#remuxMode"),
    status: $("#remuxStatus"),
    bar: $("#remuxBar"),
    text: $("#remuxText"),
    msg: $("#remuxMsg"),
    cropDialog: $("#cropDialog"),
    cropVideo: $("#cropVideo"),
    cropBox: $("#cropBox"),
    cropSize: $("#cropSize"),
  });

  els.file.addEventListener("change", () => {
    selectFile(els.file.files?.[0]);
    els.file.value = "";
  });
  for (const type of ["dragenter", "dragover"]) {
    els.drop.addEventListener(type, (event) => {
      event.preventDefault();
      els.drop.classList.add("dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    els.drop.addEventListener(type, () => els.drop.classList.remove("dragging"));
  }
  els.drop.addEventListener("drop", (event) => {
    event.preventDefault();
    selectFile(event.dataTransfer?.files?.[0]);
  });

  $("#remuxChange").addEventListener("click", () => {
    if (state.running) return;
    els.file.click();
  });
  els.format.addEventListener("change", updateOptions);
  els.compress.addEventListener("change", updateOptions);
  els.cropBtn.addEventListener("click", openCrop);
  els.cropClear.addEventListener("click", () => {
    state.crop = null;
    updateOptions();
  });
  els.go.addEventListener("click", process);
  $("#remuxCancel").addEventListener("click", cancel);

  els.cropBox.addEventListener("pointerdown", startDrag);
  els.cropBox.addEventListener("pointermove", moveDrag);
  els.cropBox.addEventListener("pointerup", endDrag);
  els.cropBox.addEventListener("pointercancel", endDrag);
  $("#cropRatios").addEventListener("click", (event) => {
    const button = event.target.closest("[data-ratio]");
    if (!button) return;
    crop.ratio = button.dataset.ratio === "free" ? null : Number(button.dataset.ratio);
    for (const chip of $("#cropRatios").children) chip.setAttribute("aria-pressed", String(chip === button));
    fitRatio(crop.ratio);
  });
  $("#cropApply").addEventListener("click", () => {
    if (crop.box) state.crop = toSource(crop.box);
    els.cropDialog.close();
    updateOptions();
  });
  window.addEventListener("resize", () => {
    if (els.cropDialog.open && crop.box) fitRatio(crop.ratio);
  });

  // don't navigate away from a file when it's dropped outside the zone.
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    if (!event.target.closest?.("#remuxDrop, #linkForm")) event.preventDefault();
  });
}
