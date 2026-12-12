const { version } = require("../package.json");

function intEnv(name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

const serverless = Boolean(process.env.VERCEL);

const config = {
  version,
  port: intEnv("PORT", 3000, { min: 1, max: 65535 }),
  serverless,
  // how many links one request may contain.
  maxBatchItems: intEnv("TOKO_MAX_BATCH", serverless ? 4 : 25, { max: 200 }),
  // how many videos a playlist link may expand into.
  maxPlaylistItems: intEnv("TOKO_MAX_PLAYLIST", serverless ? 4 : 50, { max: 500 }),
  // extractions running at once across the whole server.
  extractConcurrency: intEnv("TOKO_EXTRACT_CONCURRENCY", 4, { max: 64 }),
  // downloads streaming at once across the whole server.
  maxActiveDownloads: intEnv("TOKO_MAX_DOWNLOADS", 8, { max: 256 }),
  // requests per minute per ip.
  batchRateLimit: intEnv("TOKO_RATE_LIMIT_BATCH", 20),
  downloadRateLimit: intEnv("TOKO_RATE_LIMIT_DOWNLOAD", 60),
  // how long finished batches are kept in memory.
  batchTtlMs: 15 * 60 * 1000,
  // trust x-forwarded-for. on by default on vercel, which sets it itself.
  trustProxy: process.env.TOKO_TRUST_PROXY
    ? process.env.TOKO_TRUST_PROXY === "true"
    : serverless,
};

module.exports = config;
