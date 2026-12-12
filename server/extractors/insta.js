const ytdlp = require("./ytdlp");

const IG_APP_ID = "936619743392459";
const REQUEST_TIMEOUT_MS = 15000;
const POST_TYPES = new Set(["p", "reel", "reels", "tv"]);
const SHORTCODE_RE = /^[\w-]{5,64}$/;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

function parse(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
  if (host !== "instagram.com" && host !== "instagr.am") return null;
  return url;
}

// supports /p/x, /reel/x, /reels/x, /tv/x and /<user>/p/x, /<user>/reel/x.
function getShortcode(value) {
  const url = parse(value);
  if (!url) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  for (let i = 0; i < Math.min(parts.length - 1, 2); i += 1) {
    if (POST_TYPES.has(parts[i]) && SHORTCODE_RE.test(parts[i + 1])) return parts[i + 1];
  }
  return null;
}

function isShareLink(value) {
  const url = parse(value);
  if (!url) return false;
  const parts = url.pathname.split("/").filter(Boolean);
  return parts[0] === "share" && parts.length >= 2 && parts.length <= 3;
}

function match(url) {
  return Boolean(getShortcode(url) || isShareLink(url));
}

// /share/ links redirect to the real post.
async function resolveShareLink(value) {
  const response = await fetchWithTimeout(value, {
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT },
  });
  response.body?.cancel().catch(() => {});
  const location = response.headers.get("location");
  if (!location) throw new Error("instagram share link did not redirect to a post");
  const resolved = new URL(location, value).toString();
  if (!getShortcode(resolved)) throw new Error("instagram share link did not point to a post");
  return resolved;
}

function shortcodeToMediaId(shortcode) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // private posts carry a longer code; only the first 11 characters encode the id.
  let value = 0n;
  for (const char of shortcode.slice(0, 11)) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return null;
    value = value * 64n + BigInt(digit);
  }
  return value.toString();
}

function headers() {
  const result = {
    "User-Agent": USER_AGENT,
    Accept: "*/*",
    "X-IG-App-ID": IG_APP_ID,
    "Sec-Fetch-Site": "same-origin",
  };
  if (process.env.IG_COOKIE) result.Cookie = process.env.IG_COOKIE;
  return result;
}

async function tryJson(url) {
  try {
    const response = await fetchWithTimeout(url, { headers: headers() });
    if (!response.ok) return null;
    const type = response.headers.get("content-type") || "";
    if (!/json/i.test(type)) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function pickItem(json) {
  return (
    json?.items?.[0] ||
    json?.data?.xdt_shortcode_media ||
    json?.graphql?.shortcode_media ||
    json?.props?.pageProps?.data?.xdt_shortcode_media ||
    null
  );
}

async function fetchPost(shortcode) {
  const mediaId = shortcodeToMediaId(shortcode);
  const attempts = [
    `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`,
    mediaId ? `https://i.instagram.com/api/v1/media/${mediaId}/info/` : null,
    mediaId ? `https://www.instagram.com/api/v1/media/${mediaId}/info/` : null,
  ].filter(Boolean);

  for (const url of attempts) {
    const item = pickItem(await tryJson(url));
    if (item) return item;
  }

  // last resort: embedded json in the public page.
  try {
    const response = await fetchWithTimeout(`https://www.instagram.com/p/${shortcode}/`, { headers: headers() });
    if (!response.ok) return null;
    const html = await response.text();
    const scripts = [
      ...html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi),
      ...html.matchAll(/window\._sharedData\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/gi),
    ];
    for (const script of scripts) {
      if (!/shortcode_media|video_versions|image_versions2/.test(script[1])) continue;
      try {
        const found = findItem(JSON.parse(script[1]), 0);
        if (found) return found;
      } catch {
        // try the next script.
      }
    }
  } catch {
    // fall through.
  }
  return null;
}

// walk embedded page json looking for something shaped like a post.
function findItem(value, depth) {
  if (!value || typeof value !== "object" || depth > 12) return null;
  if (value.xdt_shortcode_media) return value.xdt_shortcode_media;
  if (value.shortcode_media) return value.shortcode_media;
  if (Array.isArray(value.items) && value.items[0] && (value.items[0].video_versions || value.items[0].image_versions2)) {
    return value.items[0];
  }
  for (const child of Object.values(value)) {
    const found = findItem(child, depth + 1);
    if (found) return found;
  }
  return null;
}

function bestCandidate(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return list.slice().sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0];
}

// one entry per media item, highest resolution only.
function collectMedia(item) {
  const nodes = [];
  if (Array.isArray(item.carousel_media) && item.carousel_media.length) {
    nodes.push(...item.carousel_media);
  } else if (Array.isArray(item.edge_sidecar_to_children?.edges) && item.edge_sidecar_to_children.edges.length) {
    nodes.push(...item.edge_sidecar_to_children.edges.map((edge) => edge.node));
  } else {
    nodes.push(item);
  }

  return nodes
    .map((node) => {
      const video = bestCandidate(node.video_versions);
      if (video?.url) return { kind: "video", url: video.url, width: video.width, height: video.height };
      if (node.video_url) {
        return { kind: "video", url: node.video_url, width: node.dimensions?.width, height: node.dimensions?.height };
      }
      const image = bestCandidate(node.image_versions2?.candidates);
      if (image?.url) return { kind: "image", url: image.url, width: image.width, height: image.height };
      if (node.display_url) {
        return { kind: "image", url: node.display_url, width: node.dimensions?.width, height: node.dimensions?.height };
      }
      return null;
    })
    .filter(Boolean);
}

async function extractDirect(url, options) {
  const shortcode = getShortcode(url);
  if (!shortcode) throw new Error("not an instagram post link");
  const item = await fetchPost(shortcode);
  if (!item) throw new Error("instagram returned no post data, it may be private or behind a login wall");

  const media = collectMedia(item);
  if (!media.length) throw new Error("no media found in this instagram post");

  const wantsAudio = options.quality === "audio";
  const formats = media.map((entry, index) => {
    const size = entry.width && entry.height ? `${entry.width}×${entry.height}` : entry.kind;
    return {
      id: `ig${index + 1}`,
      kind: entry.kind,
      mediaType: entry.kind,
      quality: media.length > 1 ? `${index + 1}/${media.length} · ${size}` : size,
      width: entry.width || null,
      height: entry.height || null,
      ext: entry.kind === "video" ? "mp4" : "jpg",
      filesize: null,
      filesizeApprox: false,
      source: "instagram",
      sourceUrl: url,
      url: entry.url,
      direct: true,
    };
  });

  const caption = item.caption?.text || item.edge_media_to_caption?.edges?.[0]?.node?.text || "";
  const username = item.user?.username || item.owner?.username || null;
  const firstLine = caption.split("\n")[0].trim();
  return {
    title: firstLine ? firstLine.slice(0, 120) : `instagram post${username ? ` by @${username}` : ""}`,
    author: username ? `@${username}` : null,
    duration: Number.isFinite(item.video_duration) ? Math.round(item.video_duration) : null,
    thumbnail: bestCandidate(item.image_versions2?.candidates)?.url || item.display_url ||
      media.find((entry) => entry.kind === "image")?.url || null,
    service: "instagram",
    gallery: media.length > 1,
    // audio-only isn't offered for instagram; the setting is noted instead.
    note: wantsAudio && media.some((entry) => entry.kind === "video") ? "instagram has no separate audio track, so the video is offered instead." : null,
    formats,
  };
}

async function extract(url, options = {}) {
  const resolved = isShareLink(url) && !getShortcode(url) ? await resolveShareLink(url) : url;
  try {
    return await extractDirect(resolved, options);
  } catch (directError) {
    // yt-dlp has its own instagram extractor; use it as a fallback.
    try {
      return await ytdlp.extract(resolved, "instagram", options);
    } catch {
      throw directError;
    }
  }
}

async function download(sourceUrl, formatId, mediaType, options) {
  if (!getShortcode(sourceUrl)) throw new Error("not an instagram post link");
  return ytdlp.download(sourceUrl, "instagram", formatId, mediaType, options);
}

module.exports = { id: "instagram", name: "instagram", media: ["video", "photo"], match, extract, download, getShortcode };
