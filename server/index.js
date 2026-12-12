const express = require("express");
const path = require("path");
const { Readable, pipeline } = require("stream");
const config = require("./config");
const { createBatch, processBatch, getBatch, serializeBatch } = require("./queue");
const { services, getService } = require("./extractors");
const { mediaHosts, thumbnailHosts, safeFetch } = require("./lib/net");
const { rateLimit } = require("./lib/ratelimit");
const { contentDisposition, contentTypeFor, sanitizeFilename } = require("./lib/filename");
const { friendlyError } = require("./lib/errors");
const { validQuality } = require("./extractors/ytdlp");

const app = express();
app.disable("x-powered-by");
if (config.trustProxy) app.set("trust proxy", true);

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

// keep in sync with the headers block in vercel.json.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://unpkg.com blob:",
  // ffmpeg.wasm's module worker imports its code from unpkg, and module
  // worker imports are checked against worker-src, not script-src.
  "worker-src 'self' blob: https://unpkg.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' blob: https: http://localhost:* http://127.0.0.1:*",
  "font-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  if (!req.path.startsWith("/api/")) {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Frame-Options", "DENY");
  }
  next();
});

// the api is public so other toko frontends can use this instance.
app.use("/api", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, Content-Length, X-Toko-Estimated-Length, RateLimit-Remaining, Retry-After");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(
  express.static(path.join(__dirname, "..", "public"), {
    extensions: ["html"],
    setHeaders(res, filePath) {
      if (/\.(png|jpe?g|gif|svg|webp|ico)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "public, max-age=604800");
      } else {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  })
);

const batchLimiter = rateLimit({ limit: config.batchRateLimit, name: "batch" });
const downloadLimiter = rateLimit({ limit: config.downloadRateLimit, name: "download" });
const thumbLimiter = rateLimit({ limit: 300, name: "thumbnail" });

app.get("/api/info", (req, res) => {
  res.json({
    name: "toko",
    version: config.version,
    services: services.map(({ id, name, media }) => ({ id, name, media })),
    limits: {
      maxBatchItems: config.maxBatchItems,
      maxPlaylistItems: config.maxPlaylistItems,
    },
    serverless: config.serverless,
  });
});

app.post("/api/batch", batchLimiter, express.json({ limit: "64kb" }), async (req, res) => {
  const { urls, quality, metadata } = req.body || {};
  if (!Array.isArray(urls) || urls.length === 0) {
    return res.status(400).json({ error: "send at least one link.", code: "invalid_body" });
  }
  if (urls.length > config.maxBatchItems) {
    return res.status(400).json({
      error: `this instance accepts up to ${config.maxBatchItems} links at once.`,
      code: "too_many_links",
    });
  }
  if (urls.some((url) => typeof url !== "string" || !url.trim() || url.length > 2048)) {
    return res.status(400).json({ error: "each link must be text, up to 2048 characters.", code: "invalid_body" });
  }

  const batch = createBatch(urls, { quality: validQuality(quality), metadata: metadata === true });

  // serverless functions stop when the response is sent, so finish first.
  if (config.serverless) {
    try {
      await processBatch(batch.id);
    } catch (error) {
      return res.status(500).json({ error: "processing failed.", detail: error.message });
    }
    return res.json(serializeBatch(batch));
  }

  res.json(serializeBatch(batch));
  processBatch(batch.id).catch(() => {});
});

app.get("/api/batch/:id", (req, res) => {
  const batch = getBatch(String(req.params.id));
  if (!batch) return res.status(404).json({ error: "this batch expired or never existed.", code: "not_found" });
  res.json(serializeBatch(batch));
});

let activeDownloads = 0;

function sendError(res, status, message, detail) {
  if (res.headersSent) return res.destroy();
  res.status(status).json({ error: message, ...(detail ? { detail } : {}) });
}

function pipeToResponse(req, res, source) {
  const nodeStream = source instanceof Readable ? source : Readable.fromWeb(source);
  pipeline(nodeStream, res, () => {});
  req.on("close", () => nodeStream.destroy());
}

// stream a file from yt-dlp, or proxy a direct media url, to the browser.
app.get("/api/download", downloadLimiter, async (req, res) => {
  const query = req.query;
  const str = (value) => (typeof value === "string" ? value : "");
  const filename = sanitizeFilename(str(query.filename), "download");
  const sourceId = str(query.source);
  const options = { quality: validQuality(str(query.quality)), metadata: str(query.metadata) === "true" };

  if (activeDownloads >= config.maxActiveDownloads) {
    res.setHeader("Retry-After", "10");
    return sendError(res, 503, "this instance is busy right now. try again in a few seconds.");
  }
  activeDownloads += 1;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeDownloads -= 1;
    }
  };
  res.once("close", release);

  try {
    // direct media links (instagram) are proxied with an allowlist.
    if (str(query.url)) {
      await proxyDirect(req, res, str(query.url), filename);
      return;
    }

    const service = getService(sourceId);
    if (!service || typeof service.download !== "function") {
      return sendError(res, 400, "unknown source.");
    }
    const mediaType = ["video", "audio", "av"].includes(str(query.mediaType)) ? str(query.mediaType) : "video";
    const stream = await service.download(str(query.sourceUrl), str(query.formatId), mediaType, options);

    res.setHeader("Content-Type", contentTypeFor(filename, mediaType === "audio" ? "audio/mp4" : "video/mp4"));
    res.setHeader("Content-Disposition", contentDisposition(filename));
    const estimate = Number(query.estimate);
    if (Number.isFinite(estimate) && estimate > 0) res.setHeader("X-Toko-Estimated-Length", String(Math.round(estimate)));
    pipeToResponse(req, res, stream);
  } catch (error) {
    const { error: message, detail } = friendlyError(error);
    sendError(res, 502, message, detail);
  }
});

async function proxyDirect(req, res, url, filename) {
  const controller = new AbortController();
  req.on("close", () => controller.abort());

  let response;
  try {
    ({ response } = await safeFetch(url, mediaHosts, {
      headers: { "User-Agent": BROWSER_UA, Accept: "video/*,audio/*,image/*,*/*;q=0.5", Referer: "https://www.instagram.com/" },
      signal: controller.signal,
    }));
  } catch (error) {
    return sendError(res, 400, "this media link was rejected.", error.message);
  }
  if (!response.ok || !response.body) {
    return sendError(res, 502, `the source answered with ${response.status}. the link may have expired, try again.`);
  }
  const upstreamType = (response.headers.get("content-type") || "").split(";")[0].trim();
  if (!/^(video|audio|image)\//i.test(upstreamType) && upstreamType !== "application/octet-stream" && upstreamType !== "binary/octet-stream") {
    response.body.cancel().catch(() => {});
    return sendError(res, 502, "the source didn't return media.");
  }
  res.setHeader("Content-Type", /^(video|audio|image)\//i.test(upstreamType) ? upstreamType : contentTypeFor(filename));
  res.setHeader("Content-Disposition", contentDisposition(filename));
  const length = response.headers.get("content-length");
  if (length && /^\d+$/.test(length)) res.setHeader("Content-Length", length);
  pipeToResponse(req, res, response.body);
}

// thumbnails go through the server so the browser never talks to the
// source directly.
const MAX_THUMB_BYTES = 4 * 1024 * 1024;
app.get("/api/thumb", thumbLimiter, async (req, res) => {
  const url = typeof req.query.url === "string" ? req.query.url : "";
  if (!url) return res.status(400).end();
  try {
    const { response } = await safeFetch(url, thumbnailHosts, {
      headers: { "User-Agent": BROWSER_UA, Accept: "image/*" },
      signal: AbortSignal.timeout(10000),
    });
    const type = (response.headers.get("content-type") || "").split(";")[0].trim();
    if (!response.ok || !/^image\/(jpeg|png|webp|gif|avif)$/i.test(type)) {
      response.body?.cancel().catch(() => {});
      return res.status(502).end();
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_THUMB_BYTES) return res.status(502).end();
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(buffer);
  } catch {
    res.status(502).end();
  }
});

app.use("/api", (req, res) => res.status(404).json({ error: "not found.", code: "not_found" }));

// malformed json and other errors in middleware.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === "entity.parse.failed" || err.type === "entity.too.large") {
    return res.status(400).json({ error: "the request body is invalid.", code: "invalid_body" });
  }
  res.status(500).json({ error: "something went wrong on the server.", code: "internal" });
});

if (require.main === module) {
  app.listen(config.port, () => {
    const dim = (text) => `\x1b[2m${text}\x1b[0m`;
    console.log(
      [
        "(\\_/)",
        "(o.o)  toko " + config.version,
        "(> <)  http://localhost:" + config.port,
        "",
        dim("<3 from atmoss · https://discord.gg/AGd3PgxwMA"),
      ].join("\n")
    );
  });
}

module.exports = app;
