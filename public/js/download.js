import { saveBlob } from "./util.js";
import { log } from "./settings.js";

// files bigger than this go to the browser's download manager even in
// "in page" mode, so we never hold gigabytes in memory.
const MAX_IN_MEMORY = 1.5 * 1024 * 1024 * 1024;

export class DownloadError extends Error {
  constructor(message, detail = null) {
    super(message);
    this.detail = detail;
  }
}

async function errorFrom(response) {
  try {
    const data = await response.json();
    return new DownloadError(data.error || `the server answered ${response.status}.`, data.detail || null);
  } catch {
    if (response.status === 429) return new DownloadError("too many downloads at once. wait a moment and try again.");
    return new DownloadError(`the server answered ${response.status}.`);
  }
}

// fetch the file ourselves so we can show progress, then save it.
async function downloadInPage(url, filename, { estimate, signal, onProgress }) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new DownloadError("couldn't reach the server. check your connection.", String(error?.message || error));
  }
  if (!response.ok || !response.body) throw await errorFrom(response);

  const exact = Number(response.headers.get("content-length")) || 0;
  const total = exact || Number(response.headers.get("x-toko-estimated-length")) || estimate || 0;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  const started = performance.now();
  let lastEmit = 0;

  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new DownloadError("the download was interrupted. try again.", String(error?.message || error));
    }
    if (step.done) break;
    chunks.push(step.value);
    received += step.value.byteLength;
    const now = performance.now();
    if (now - lastEmit > 120) {
      lastEmit = now;
      const seconds = (now - started) / 1000;
      onProgress?.({ received, total, exact: Boolean(exact), speed: seconds > 0.3 ? received / seconds : 0 });
    }
  }

  if (exact && received < exact) throw new DownloadError("the download ended early. try again.");
  if (!received) throw new DownloadError("the server sent an empty file.");
  const type = response.headers.get("content-type") || "application/octet-stream";
  saveBlob(new Blob(chunks, { type }), filename);
  return { received };
}

// hand the url to the browser. a hidden iframe keeps the page in place; if
// the server answers with an error page instead of a file, the iframe loads
// it and we can read the message (same origin only).
function downloadInBrowser(url) {
  // other instances can't be framed. only used for huge files from them;
  // the attachment header keeps the page from navigating away.
  if (new URL(url, location.href).origin !== location.origin) {
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return Promise.resolve({ handedOff: true });
  }
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.setAttribute("aria-hidden", "true");
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    frame.addEventListener("load", () => {
      let message = null;
      try {
        const text = frame.contentDocument?.body?.innerText || "";
        if (text) {
          try {
            message = JSON.parse(text).error || null;
          } catch {
            message = null;
          }
        }
      } catch {
        // cross-origin instance: we can't see what happened.
      }
      setTimeout(() => frame.remove(), 1000);
      if (message) finish(reject, new DownloadError(message));
      else finish(resolve, { handedOff: true });
    });
    frame.src = url;
    document.body.appendChild(frame);
    // attachments never fire "load". after a short wait assume the browser
    // took it, and clean the frame up much later so slow starts still work.
    setTimeout(() => finish(resolve, { handedOff: true }), 4000);
    setTimeout(() => frame.remove(), 10 * 60 * 1000);
  });
}

export async function startDownload({ url, filename, estimate, method, signal, onProgress }) {
  const huge = Number.isFinite(estimate) && estimate > MAX_IN_MEMORY;
  const crossOrigin = new URL(url, location.href).origin !== location.origin;
  log("download", { url, filename, method, estimate });
  // for other instances, fetching in page is the only way to see errors.
  if (huge || (method === "browser" && !crossOrigin)) {
    return downloadInBrowser(url);
  }
  return downloadInPage(url, filename, { estimate, signal, onProgress });
}
