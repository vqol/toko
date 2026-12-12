// small fixed-window rate limiter kept in memory. good enough for a single
// process; serverless instances each keep their own window.
function rateLimit({ windowMs = 60_000, limit, name }) {
  const hits = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.reset <= now) hits.delete(key);
    }
  }, windowMs);
  sweep.unref?.();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, limit - entry.count);
    res.setHeader("RateLimit-Limit", String(limit));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil((entry.reset - now) / 1000)));

    if (entry.count > limit) {
      res.setHeader("Retry-After", String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({
        error: `too many ${name} requests. try again in ${Math.ceil((entry.reset - now) / 1000)}s.`,
        code: "rate_limited",
      });
    }
    next();
  };
}

module.exports = { rateLimit };
