// talking to a toko instance. "" is this site; fallback instances are full origins.

export function normalizeInstance(value) {
  try {
    const url = new URL(String(value).trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function readError(response) {
  try {
    const data = await response.json();
    return { message: data.error || `server answered ${response.status}`, detail: data.detail || null, code: data.code || null };
  } catch {
    return { message: `server answered ${response.status}`, detail: null, code: null };
  }
}

export class ApiError extends Error {
  constructor(message, { status = 0, detail = null, code = null } = {}) {
    super(message);
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}

async function request(url, options = {}, timeoutMs = 20000) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const message = error?.name === "TimeoutError" ? "the server took too long to answer." : "couldn't reach the server. check your connection.";
    throw new ApiError(message, { detail: String(error?.message || error) });
  }
  if (!response.ok) {
    const { message, detail, code } = await readError(response);
    throw new ApiError(message, { status: response.status, detail, code });
  }
  try {
    return await response.json();
  } catch {
    throw new ApiError("the server sent an invalid response.", { status: response.status });
  }
}

export function getInfo(endpoint = "", timeoutMs = 8000) {
  return request(`${endpoint}/api/info`, {}, timeoutMs);
}

export function submitBatch(endpoint, body) {
  // serverless instances answer only after processing, so allow longer.
  return request(
    `${endpoint}/api/batch`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    90000
  );
}

export function getBatch(endpoint, id) {
  return request(`${endpoint}/api/batch/${encodeURIComponent(id)}`, {}, 15000);
}

export function thumbUrl(endpoint, url) {
  if (!url || !/^https?:\/\//i.test(url)) return "";
  return `${endpoint}/api/thumb?url=${encodeURIComponent(url)}`;
}

export function downloadUrl(endpoint, format, { filename, quality, metadata }) {
  const params = new URLSearchParams({ filename, quality, metadata: String(metadata) });
  if (format.direct && format.url) {
    params.set("url", format.url);
  } else {
    params.set("source", format.source);
    params.set("sourceUrl", format.sourceUrl);
    params.set("formatId", format.id);
    params.set("mediaType", format.mediaType);
    if (format.filesize) params.set("estimate", String(format.filesize));
  }
  return `${endpoint}/api/download?${params}`;
}
