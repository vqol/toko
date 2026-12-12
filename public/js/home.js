import { $, $$, escapeHtml, icon, formatBytes, formatDuration, formatEta, safeFilename, extractLinks, toast, animate, swapText, popText, shake, openPopover, closePopover, shimmerHtml, CHECK_SVG } from "./util.js";
import { settings, setSetting, onSettingsChange, effectiveQuality, QUALITIES, log } from "./settings.js";
import { submitBatch, getBatch, thumbUrl, downloadUrl, normalizeInstance, ApiError } from "./api.js";
import { startDownload, DownloadError } from "./download.js";

const STATUS_LABEL = { queued: "waiting", processing: "fetching info", done: "ready", error: "failed" };
const UNSUPPORTED = "this link isn't supported";

const state = {
  items: [], // newest first
  limits: { maxBatchItems: 25 },
  serviceNames: new Map(),
  bulk: null, // { cancelled } while "download all" runs
  submitting: false,
};

let keySeq = 0;
const newKey = () => `r${++keySeq}`;
const rendered = new Map(); // key -> { el, sig }

const els = {};

// ---------- input ----------

function cleanLine(line) {
  let value = line.trim();
  const markdown = value.match(/^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i);
  if (markdown) value = markdown[1];
  const angled = value.match(/^<(https?:\/\/[^>\s]+)>$/i);
  if (angled) value = angled[1];
  return value;
}

// every link in the box, plus lines that aren't links at all.
function readInput() {
  const links = [];
  const junk = [];
  for (const raw of els.input.value.split(/\r?\n/)) {
    const line = cleanLine(raw);
    if (!line) continue;
    if (/^https?:\/\/\S+$/i.test(line)) {
      links.push(line);
      continue;
    }
    const found = extractLinks(line);
    if (found.length) links.push(...found);
    else if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i.test(line)) links.push(`https://${line}`);
    else junk.push(line);
  }
  return { links: [...new Set(links)], junk };
}

function autosize() {
  const input = els.input;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 280)}px`;
}

function updateInputMeta() {
  autosize();
  const { links, junk } = readInput();
  els.clear.hidden = !els.input.value;
  popText(els.linkCount, links.length > 1 ? `${links.length} links` : "");
  if (junk.length && els.input.value.trim()) {
    setFormMsg(`${junk.length === 1 ? "one line isn't" : `${junk.length} lines aren't`} a link and will be skipped.`, "warn");
  } else if (els.msg.classList.contains("warn")) {
    setFormMsg("");
  }
}

function setFormMsg(text, type = "") {
  els.msg.textContent = text;
  els.msg.className = `form-msg${type ? ` ${type}` : ""}`;
}

function appendLinks(links) {
  if (!links.length) return false;
  const current = els.input.value.trim();
  const existing = new Set(readInput().links);
  const fresh = links.filter((link) => !existing.has(link));
  if (!fresh.length) return true;
  els.input.value = current ? `${current}\n${fresh.join("\n")}` : fresh.join("\n");
  updateInputMeta();
  return true;
}

let pasteTimer = 0;
function flashPasted() {
  const swap = $("#pasteBtn .swap");
  swap.dataset.state = "b";
  clearTimeout(pasteTimer);
  pasteTimer = setTimeout(() => {
    swap.dataset.state = "a";
  }, 1200);
}

async function pasteFromClipboard() {
  if (!navigator.clipboard?.readText) {
    els.input.focus();
    toast("your browser doesn't allow reading the clipboard here. press ctrl+v (or ⌘v) instead.");
    return;
  }
  try {
    const text = await navigator.clipboard.readText();
    const links = extractLinks(text);
    if (!links.length) {
      toast("there's no link in your clipboard.");
      return;
    }
    appendLinks(links);
    flashPasted();
    els.input.focus();
  } catch {
    els.input.focus();
    toast("clipboard access was blocked. press ctrl+v (or ⌘v) to paste instead.");
  }
}

// ---------- submitting ----------

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function makeItem(server, endpoint, batchId, extra = {}) {
  return {
    key: newKey(),
    serverId: server.id,
    url: server.url,
    status: server.status,
    service: server.service,
    result: server.result,
    error: server.error,
    detail: server.detail,
    parentId: server.parentId || null,
    endpoint,
    batchId,
    tried: [endpoint],
    dl: null,
    ...extra,
  };
}

export async function submitLinks(links, { auto = false } = {}) {
  if (state.submitting) return;
  if (!links.length) {
    setFormMsg("paste a link first.", "error");
    shake(els.form);
    els.input.focus();
    return;
  }
  state.submitting = true;
  setBusy(true);
  setFormMsg("");

  const body = { quality: effectiveQuality(), metadata: settings.metadata };
  const groups = chunk(links, Math.max(1, state.limits.maxBatchItems));
  const singleLink = links.length === 1 && auto;
  let anyAccepted = false;

  try {
    for (const urls of groups) {
      let data;
      try {
        data = await submitBatch("", { ...body, urls });
      } catch (error) {
        log("submit failed", error);
        // nothing reached this instance: try the fallback instances.
        const fallback = await submitToFallback(urls, body);
        if (fallback) {
          addBatch(fallback.data, fallback.endpoint, { auto: singleLink });
          anyAccepted = true;
          continue;
        }
        setFormMsg(error instanceof ApiError ? error.message : "something went wrong. try again.", "error");
        break;
      }
      addBatch(data, "", { auto: singleLink });
      anyAccepted = true;
    }
    if (anyAccepted) {
      els.input.value = "";
      updateInputMeta();
    }
  } finally {
    state.submitting = false;
    setBusy(false);
  }
}

async function submitToFallback(urls, body) {
  for (const endpoint of settings.instances.map(normalizeInstance).filter(Boolean)) {
    try {
      return { data: await submitBatch(endpoint, { ...body, urls }), endpoint };
    } catch (error) {
      log("fallback instance failed", endpoint, error);
    }
  }
  return null;
}

function addBatch(data, endpoint, { auto }) {
  const fresh = data.items.map((server) => makeItem(server, endpoint, data.id, { auto }));
  state.items.unshift(...fresh);
  render();
  if (data.finished) onBatchFinished(endpoint, data.id);
  else poll(endpoint, data.id);
  els.section.scrollIntoView?.({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
}

function setBusy(busy) {
  els.go.disabled = busy;
  els.form.setAttribute("aria-busy", String(busy));
  $(".swap", els.go).dataset.state = busy ? "b" : "a";
  swapText($(".label", els.go), busy ? "sending" : "download");
}

// ---------- polling ----------

function poll(endpoint, batchId) {
  let delay = 400;
  let failures = 0;
  const tick = async () => {
    if (!state.items.some((item) => item.batchId === batchId && item.endpoint === endpoint)) return; // cleared
    let data;
    try {
      data = await getBatch(endpoint, batchId);
      failures = 0;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        failBatch(endpoint, batchId, "this request expired on the server. try again.");
        return;
      }
      failures += 1;
      if (failures > 6) {
        failBatch(endpoint, batchId, "lost connection to the server. try again.");
        return;
      }
      setTimeout(tick, 1500 * failures);
      return;
    }
    mergeBatch(endpoint, data);
    if (data.finished) {
      onBatchFinished(endpoint, batchId);
      return;
    }
    delay = Math.min(1500, delay + 150);
    setTimeout(tick, delay);
  };
  setTimeout(tick, delay);
}

function failBatch(endpoint, batchId, message) {
  for (const item of state.items) {
    if (item.batchId === batchId && item.endpoint === endpoint && (item.status === "queued" || item.status === "processing")) {
      item.status = "error";
      item.error = message;
    }
  }
  render();
}

// sync local items with the server's view of a batch. playlists replace
// their own entry with one item per video.
function mergeBatch(endpoint, data) {
  const local = state.items.filter((item) => item.batchId === data.id && item.endpoint === endpoint);
  const byServerId = new Map(local.map((item) => [item.serverId, item]));
  const seen = new Set();

  for (const server of data.items) {
    seen.add(server.id);
    const existing = byServerId.get(server.id);
    if (existing) {
      Object.assign(existing, {
        status: server.status,
        service: server.service,
        result: server.result,
        error: server.error,
        detail: server.detail,
      });
      continue;
    }
    // a new child, usually from a playlist: put it where its parent was,
    // after any siblings already placed.
    const item = makeItem(server, endpoint, data.id, { auto: false });
    let index = -1;
    for (let i = state.items.length - 1; i >= 0; i -= 1) {
      const candidate = state.items[i];
      if (candidate.batchId !== data.id || candidate.endpoint !== endpoint) continue;
      if (candidate.serverId === server.parentId || candidate.parentId === server.parentId) {
        index = i;
        break;
      }
    }
    if (index === -1) state.items.push(item);
    else state.items.splice(index + 1, 0, item);
  }

  // drop entries the server replaced (the playlist itself).
  state.items = state.items.filter(
    (item) => item.batchId !== data.id || item.endpoint !== endpoint || seen.has(item.serverId)
  );
  render();
}

function onBatchFinished(endpoint, batchId) {
  const items = state.items.filter((item) => item.batchId === batchId && item.endpoint === endpoint);

  // retry failures on the next fallback instance.
  const instances = settings.instances.map(normalizeInstance).filter(Boolean);
  for (const item of items) {
    if (item.status !== "error" || !item.error || item.error.startsWith(UNSUPPORTED)) continue;
    const next = instances.find((instance) => !item.tried.includes(instance));
    if (next) retryItem(item, next);
  }

  // single link pasted with auto-download on: save it now.
  const done = items.filter((item) => item.status === "done");
  if (settings.autoDownload && items.length === 1 && done.length === 1 && done[0].auto) {
    done[0].auto = false;
    downloadItem(done[0], 0);
  }

  if (document.hidden && done.length) {
    document.title = `(${done.length} ready) toko`;
  }
}

async function retryItem(item, endpoint = item.endpoint) {
  item.status = "processing";
  item.error = null;
  item.detail = null;
  item.result = null;
  item.dl = null;
  if (!item.tried.includes(endpoint)) item.tried.push(endpoint);
  render();
  let data;
  try {
    data = await submitBatch(endpoint, { urls: [item.url], quality: effectiveQuality(), metadata: settings.metadata });
  } catch (error) {
    item.status = "error";
    item.error = error instanceof ApiError ? error.message : "couldn't retry this link.";
    item.detail = error?.detail || null;
    render();
    return;
  }
  const server = data.items[0];
  if (!server) return;
  item.serverId = server.id;
  item.batchId = data.id;
  item.endpoint = endpoint;
  item.parentId = null;
  if (data.items.length > 1 && server.parentId) {
    // a playlist that was already expanded: children slot in where this
    // item is, and the merge drops the item itself.
    item.serverId = server.parentId;
  }
  mergeBatch(endpoint, data);
  if (data.finished) onBatchFinished(endpoint, data.id);
  else poll(endpoint, data.id);
}

// ---------- downloads ----------

function formatsOf(item) {
  return item.result?.formats || [];
}

function filenameFor(item, format, index) {
  const result = item.result;
  const title = safeFilename(result.title, item.service || "download");
  const formats = formatsOf(item);
  const gallery = result.gallery && formats.length > 1;
  const label = gallery ? `${index + 1} of ${formats.length}` : format.quality;
  const service = settings.filenameStyle === "service" ? item.service : null;
  let name;
  if (settings.filenameStyle === "title") name = gallery ? `${title} ${index + 1}` : title;
  else name = `${title} (${[label, service].filter(Boolean).join(", ")})`;
  return `${name}.${format.ext}`;
}

export function downloadItem(item, index) {
  const format = formatsOf(item)[index];
  if (!format) return Promise.resolve(false);
  if (item.dl?.state === "active") return Promise.resolve(false);

  const controller = new AbortController();
  item.dl = { state: "active", index, received: 0, total: format.filesize || 0, exact: false, speed: 0, controller };
  render();

  const url = downloadUrl(item.endpoint, format, {
    filename: filenameFor(item, format, index),
    quality: effectiveQuality(),
    metadata: settings.metadata,
  });

  return startDownload({
    url,
    filename: filenameFor(item, format, index),
    estimate: format.filesize || 0,
    method: settings.downloadMethod,
    signal: controller.signal,
    onProgress: (progress) => {
      if (item.dl?.controller !== controller) return;
      Object.assign(item.dl, progress);
      paintProgress(item);
    },
  }).then(
    (outcome) => {
      if (item.dl?.controller !== controller) return false;
      item.dl = {
        state: "done",
        index,
        message: outcome.handedOff ? "sent to your browser's downloads." : `saved ${formatBytes(outcome.received)}.`,
      };
      render();
      return true;
    },
    (error) => {
      if (item.dl?.controller !== controller) return false;
      if (error?.name === "AbortError") {
        item.dl = null;
      } else {
        item.dl = {
          state: "error",
          index,
          message: error instanceof DownloadError ? error.message : "the download failed. try again.",
          detail: error?.detail || String(error?.message || error),
        };
      }
      render();
      return false;
    }
  );
}

async function downloadAll() {
  if (state.bulk) {
    state.bulk.cancelled = true;
    for (const item of state.items) if (item.dl?.state === "active") item.dl.controller.abort();
    return;
  }
  const jobs = [];
  for (const item of [...state.items].reverse()) {
    if (item.status !== "done") continue;
    const formats = formatsOf(item);
    if (item.result.gallery) formats.forEach((_, index) => jobs.push([item, index]));
    else if (item.dl?.state !== "done") jobs.push([item, 0]);
  }
  if (!jobs.length) {
    toast("everything here is already downloaded.");
    return;
  }
  state.bulk = { cancelled: false };
  render();
  let ok = 0;
  for (const [item, index] of jobs) {
    if (state.bulk.cancelled) break;
    if (!state.items.includes(item)) continue;
    if (await downloadItem(item, index)) ok += 1;
  }
  const cancelled = state.bulk.cancelled;
  state.bulk = null;
  render();
  toast(cancelled ? `stopped after ${ok} of ${jobs.length}.` : `${ok} of ${jobs.length} downloaded.`, {
    type: ok === jobs.length ? "info" : "error",
  });
}

// ---------- rendering ----------

function primaryLabel(item, format) {
  const size = format.filesize ? `<span class="size">${format.filesizeApprox ? "~" : ""}${formatBytes(format.filesize)}</span>` : "";
  const what = format.kind === "audio" ? "audio" : format.kind === "image" ? "photo" : format.quality;
  const extra = format.kind === "audio" && format.quality !== "audio" ? ` · ${escapeHtml(format.quality)}` : "";
  return `${icon("download")}<span>download ${escapeHtml(what)}${extra}</span>${size}`;
}

function formatChip(format, index, busy) {
  const kindIcon = format.kind === "audio" ? "music" : format.kind === "image" ? "image" : "video";
  const size = format.filesize ? `<span class="size">${format.filesizeApprox ? "~" : ""}${formatBytes(format.filesize)}</span>` : "";
  const codec = format.codec && format.codec !== "h264" ? `<span class="codec">${escapeHtml(format.codec)}</span>` : "";
  const label = format.kind === "audio" && format.quality === "audio" ? "audio" : format.quality;
  return `<button class="button small" type="button" data-act="dl" data-index="${index}" ${busy ? "disabled" : ""}
    title="download ${escapeHtml(label)}${format.codec ? ` (${escapeHtml(format.codec)})` : ""}">${icon(kindIcon)}${escapeHtml(label)}${codec}${size}</button>`;
}

function serviceName(id) {
  return state.serviceNames.get(id) || id || "link";
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function cardHtml(item) {
  const { result, status } = item;
  const busy = item.dl?.state === "active";
  const formats = formatsOf(item);
  const thumb = result?.thumbnail ? thumbUrl(item.endpoint, result.thumbnail) : "";
  const kindIcon = formats[0]?.kind === "audio" || item.service === "soundcloud" ? "music" : formats[0]?.kind === "image" ? "image" : "video";
  const pending = status === "queued" || status === "processing";

  const subBits = [];
  if (result?.author) subBits.push(escapeHtml(result.author));
  if (item.endpoint) subBits.push(`via ${escapeHtml(hostOf(item.endpoint))}`);

  let body = "";
  if (status === "done" && formats.length) {
    const primary = formats[0];
    const rest = formats.slice(1);
    const all = result.gallery && formats.length > 1
      ? `<button class="button small" type="button" data-act="all" ${busy ? "disabled" : ""}>${icon("download")}<span>all ${formats.length}</span></button>`
      : "";
    body += `<div class="result-actions">
      <button class="button small primary" type="button" data-act="dl" data-index="0" ${busy ? "disabled" : ""}>${primaryLabel(item, primary)}</button>
      ${all}
      ${rest.map((format, i) => formatChip(format, i + 1, busy)).join("")}
    </div>`;
    if (result.note) body += `<p class="result-note">${escapeHtml(result.note)}</p>`;
  } else if (status === "error") {
    body += `<p class="result-error">${escapeHtml(item.error || "something went wrong.")}</p>`;
    if (!String(item.error || "").startsWith(UNSUPPORTED)) {
      body += `<div class="result-actions"><button class="button small" type="button" data-act="retry">${icon("retry")}<span>try again</span></button></div>`;
    }
  }

  if (item.dl?.state === "active") {
    body += `<div class="progress" data-progress>
      <div class="bar indeterminate"><span></span></div>
      <div class="progress-row"><span class="text">starting…</span><button class="button small bare" type="button" data-act="cancel">cancel</button></div>
    </div>`;
  } else if (item.dl?.state === "done") {
    body += `<p class="dl-msg ok">${CHECK_SVG}<span>${escapeHtml(item.dl.message)}</span></p>`;
  } else if (item.dl?.state === "error") {
    body += `<p class="dl-msg error">${escapeHtml(item.dl.message)}</p>`;
  }

  if (settings.debug) {
    const debug = { url: item.url, endpoint: item.endpoint || location.origin, status, error: item.error, detail: item.detail, download: item.dl && { ...item.dl, controller: undefined }, result };
    body += `<details class="details"><summary>details</summary><pre>${escapeHtml(JSON.stringify(debug, null, 2))}</pre></details>`;
  } else if (status === "error" && item.detail) {
    body += `<details class="details"><summary>details</summary><pre>${escapeHtml(item.detail)}</pre></details>`;
  } else if (item.dl?.state === "error" && item.dl.detail) {
    body += `<details class="details"><summary>details</summary><pre>${escapeHtml(item.dl.detail)}</pre></details>`;
  }

  const title = result?.title
    ? `<h3 class="result-title" title="${escapeHtml(result.title)}">${escapeHtml(result.title)}</h3>`
    : `<p class="result-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</p>`;

  return `
    <div class="thumb${pending ? " loading" : ""}">
      ${icon(kindIcon, "icon")}
      ${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}
      ${result?.duration ? `<span class="duration">${formatDuration(result.duration)}</span>` : ""}
    </div>
    <div class="result-body">
      <div class="result-top">
        <span class="svc">${escapeHtml(serviceName(item.service || result?.service) || hostOf(item.url))}</span>
        <span class="status ${status}">${pending ? shimmerHtml(STATUS_LABEL[status]) : STATUS_LABEL[status] || status}</span>
        <button class="icon-button" type="button" data-act="remove" aria-label="remove from list" title="remove">${icon("x", "icon sm")}</button>
      </div>
      ${title}
      ${subBits.length ? `<p class="result-sub">${subBits.join(" · ")}</p>` : ""}
      ${pending && !result ? `<div class="skeleton" aria-hidden="true"><span></span><span></span><span></span></div>` : ""}
      ${body}
    </div>`;
}

function signature(item) {
  return JSON.stringify([
    item.status, item.result, item.error, item.detail, item.endpoint, settings.debug,
    item.dl && item.dl.state, item.dl && item.dl.index, item.dl && item.dl.message,
  ]);
}

function render() {
  const list = els.results;
  const keys = new Set(state.items.map((item) => item.key));
  for (const [key, entry] of rendered) {
    if (!keys.has(key)) {
      entry.el.remove();
      rendered.delete(key);
    }
  }
  let previous = null;
  for (const item of state.items) {
    let entry = rendered.get(item.key);
    const sig = signature(item);
    if (!entry) {
      const el = document.createElement("li");
      el.className = "result";
      el.dataset.key = item.key;
      entry = { el, sig: null, status: item.status };
      rendered.set(item.key, entry);
    }
    if (entry.sig !== sig) {
      entry.el.innerHTML = cardHtml(item);
      // finished fetching: the real content sharpens in over the skeleton.
      const wasPending = entry.status === "queued" || entry.status === "processing";
      if (wasPending && (item.status === "done" || item.status === "error")) {
        entry.el.classList.remove("reveal");
        void entry.el.offsetWidth;
        entry.el.classList.add("reveal");
        if (item.status === "error") shake(entry.el);
      }
      entry.status = item.status;
      entry.sig = sig;
      if (item.dl?.state === "active") paintProgress(item);
    }
    const expected = previous ? previous.nextSibling : list.firstChild;
    if (expected !== entry.el) list.insertBefore(entry.el, expected);
    previous = entry.el;
  }

  const total = state.items.length;
  els.section.hidden = total === 0;
  els.save.classList.toggle("has-results", total > 0);
  popText(els.resultsCount, total ? String(total) : "");
  const ready = state.items.filter((item) => item.status === "done").length;
  els.downloadAll.hidden = ready < 2 && !state.bulk;
  swapText(els.downloadAll.querySelector("span"), state.bulk ? "stop" : `download all ${ready}`);
  updateActivity();
}

function paintProgress(item) {
  const entry = rendered.get(item.key);
  const box = entry?.el.querySelector("[data-progress]");
  if (!box || item.dl?.state !== "active") return;
  const { received, total, exact, speed } = item.dl;
  const bar = box.querySelector(".bar");
  const fill = bar.firstElementChild;
  const text = box.querySelector(".text");
  if (total && received) {
    // estimates can be off: never show more than 99% until it's done.
    const pct = Math.min(exact ? 100 : 99, (received / total) * 100);
    bar.classList.remove("indeterminate");
    fill.style.width = `${pct.toFixed(1)}%`;
    const eta = speed > 0 && received < total ? formatEta((total - received) / speed) : "";
    text.textContent = `${formatBytes(received)} of ${exact ? "" : "~"}${formatBytes(total)}${speed ? ` · ${formatBytes(speed)}/s` : ""}${eta ? ` · ${eta} left` : ""}`;
  } else if (received) {
    text.textContent = `${formatBytes(received)}${speed ? ` · ${formatBytes(speed)}/s` : ""}`;
  } else {
    text.textContent = settings.downloadMethod === "browser" ? "handing off to your browser…" : "preparing the file…";
  }
}

// sidebar / topbar indicator and tab title.
function updateActivity() {
  const working = state.items.filter((item) => item.status === "queued" || item.status === "processing").length;
  const downloading = state.items.filter((item) => item.dl?.state === "active").length;
  const badge = $("[data-badge]");
  badge.hidden = !(working || downloading);
  popText(badge, working || downloading ? String(working + downloading) : "");
  if (!document.hidden) document.title = working ? `(${working}) toko` : baseTitle();
}

let titleFn = () => "toko";
export function setTitleSource(fn) {
  titleFn = fn;
}
function baseTitle() {
  return titleFn();
}
export function refreshTitle() {
  updateActivity();
}

// ---------- clipboard hints ----------

const suggested = new Set();
async function maybeSuggestClipboard() {
  if (!settings.clipboardHints || !navigator.clipboard?.readText || !navigator.permissions?.query) return;
  try {
    const permission = await navigator.permissions.query({ name: "clipboard-read" });
    if (permission.state !== "granted") return;
    const links = extractLinks(await navigator.clipboard.readText());
    const link = links[0];
    if (!link || suggested.has(link)) return;
    if (readInput().links.includes(link) || state.items.some((item) => item.url === link)) return;
    suggested.add(link);
    const short = link.length > 48 ? `${link.slice(0, 48)}…` : link;
    toast(`paste ${short}?`, { action: { label: "paste", run: () => appendLinks([link]) }, timeout: 7000 });
  } catch {
    // clipboard-read isn't a known permission in some browsers.
  }
}

// ---------- setup ----------

export function setServices(services, limits) {
  state.serviceNames = new Map(services.map((service) => [service.id, service.name]));
  if (limits?.maxBatchItems) state.limits.maxBatchItems = limits.maxBatchItems;
  if (els.servicesToggle) els.servicesToggle.textContent = `${services.length} services`;
  els.services.innerHTML =
    services.map((service) => `<span class="service">${escapeHtml(service.name)}</span>`).join("") +
    `<p class="services-note">public posts only. a service can stop working on any instance when it changes things on its end.</p>`;
  render();
}

function paintMode() {
  for (const button of els.modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === settings.mode));
  els.qualityWrap.hidden = settings.mode === "audio";
}

function fillQualitySelects() {
  for (const select of $$("[data-quality-select]")) {
    select.innerHTML = QUALITIES.map((q) => `<option value="${q.id}">${escapeHtml(q.label)}</option>`).join("");
    select.value = settings.quality;
    select.addEventListener("change", () => setSetting("quality", select.value));
  }
}

export function initHome() {
  els.form = $("#linkForm");
  els.input = $("#urls");
  els.clear = $("#clearInput");
  els.linkCount = $("#linkCount");
  els.msg = $("#formMsg");
  els.go = $("#goBtn");
  els.section = $("#resultsSection");
  els.results = $("#results");
  els.resultsCount = $("#resultsCount");
  els.downloadAll = $("#downloadAll");
  els.services = $("#servicesList");
  els.save = $('[data-view="home"]');
  els.servicesToggle = $("#servicesToggle");
  els.modeButtons = $$("#modeSwitch [data-mode]");
  els.qualityWrap = $("#qualityWrap");

  fillQualitySelects();
  paintMode();
  for (const button of els.modeButtons) {
    button.addEventListener("click", () => setSetting("mode", button.dataset.mode));
  }
  const setServicesOpen = (open) => {
    els.servicesToggle.setAttribute("aria-expanded", String(open));
    if (open) openPopover(els.services);
    else closePopover(els.services);
  };
  els.servicesToggle.addEventListener("click", () => setServicesOpen(els.servicesToggle.getAttribute("aria-expanded") !== "true"));
  document.addEventListener("click", (event) => {
    if (els.services.hidden || els.servicesToggle.getAttribute("aria-expanded") !== "true") return;
    if (!event.target.closest?.("#servicesList, #servicesToggle")) setServicesOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && els.servicesToggle.getAttribute("aria-expanded") === "true") {
      setServicesOpen(false);
      els.servicesToggle.focus();
    }
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const { links } = readInput();
    submitLinks(links, { auto: true });
  });
  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      els.form.requestSubmit();
    }
  });
  els.input.addEventListener("input", updateInputMeta);
  els.clear.addEventListener("click", () => {
    const finish = () => {
      els.input.value = "";
      els.input.style.opacity = "";
      updateInputMeta();
      setFormMsg("");
      els.input.focus();
    };
    const out = animate(els.input, [{ opacity: 1, filter: "blur(0)", transform: "none" }, { opacity: 0, filter: "blur(6px)", transform: "scale(0.98)" }], { duration: 220, easing: "ease-in" });
    if (!out) return finish();
    els.input.style.opacity = "0";
    out.finished.then(finish, finish);
  });
  $("#pasteBtn").addEventListener("click", pasteFromClipboard);

  // pasting anywhere on the home page fills the box.
  document.addEventListener("paste", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;
    if (els.save.hidden) return;
    const links = extractLinks(event.clipboardData?.getData("text") || "");
    if (!links.length) return;
    event.preventDefault();
    appendLinks(links);
    els.input.focus();
  });

  // dropping a link (dragged from another tab) onto the box.
  els.form.addEventListener("dragover", (event) => {
    if ([...(event.dataTransfer?.types || [])].some((t) => t === "text/uri-list" || t === "text/plain")) {
      event.preventDefault();
      els.form.classList.add("dragging");
    }
  });
  els.form.addEventListener("dragleave", (event) => {
    if (!els.form.contains(event.relatedTarget)) els.form.classList.remove("dragging");
  });
  els.form.addEventListener("drop", (event) => {
    els.form.classList.remove("dragging");
    const text = event.dataTransfer?.getData("text/uri-list") || event.dataTransfer?.getData("text/plain") || "";
    const links = extractLinks(text);
    if (!links.length) return;
    event.preventDefault();
    appendLinks(links);
  });

  els.results.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-act]");
    if (!button) return;
    const key = button.closest("li[data-key]")?.dataset.key;
    const item = state.items.find((entry) => entry.key === key);
    if (!item) return;
    const act = button.dataset.act;
    if (act === "dl") downloadItem(item, Number(button.dataset.index) || 0);
    else if (act === "all") downloadGallery(item);
    else if (act === "cancel") item.dl?.controller?.abort();
    else if (act === "retry") retryItem(item, "");
    else if (act === "remove") {
      item.dl?.controller?.abort();
      state.items = state.items.filter((entry) => entry !== item);
      render();
    }
  });

  // broken thumbnails fall back to the icon underneath.
  els.results.addEventListener("error", (event) => {
    if (event.target instanceof HTMLImageElement) event.target.remove();
  }, true);

  els.downloadAll.addEventListener("click", downloadAll);
  $("#clearResults").addEventListener("click", () => {
    for (const item of state.items) item.dl?.controller?.abort?.();
    if (state.bulk) state.bulk.cancelled = true;
    state.items = [];
    render();
    els.input.focus();
  });

  window.addEventListener("focus", maybeSuggestClipboard);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) updateActivity();
  });

  onSettingsChange((key) => {
    if (key === "quality" || key === "*") for (const select of $$("[data-quality-select]")) select.value = settings.quality;
    if (key === "mode" || key === "*") paintMode();
    if (key === "debug" || key === "*") render();
  });

  updateInputMeta();
  render();
}

async function downloadGallery(item) {
  const formats = formatsOf(item);
  for (let index = 0; index < formats.length; index += 1) {
    if (!state.items.includes(item)) return;
    await downloadItem(item, index);
  }
}

export function focusInput() {
  els.input?.focus({ preventScroll: true });
}

export function prefill(links) {
  if (appendLinks(links)) submitLinks(readInput().links, { auto: true });
}
