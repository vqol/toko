const ytdlp = require("./ytdlp");
const youtube = require("./youtube");
const insta = require("./insta");

function parseUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

function hostOf(url) {
  return url.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, "");
}

// a service handled entirely by yt-dlp. `routes` maps a host matcher to the
// path patterns that point at a single piece of media on that host.
function ytdlpService({ id, name, routes, media }) {
  const match = (value) => {
    const url = parseUrl(value);
    if (!url) return false;
    const host = hostOf(url);
    return routes.some(({ host: hostPattern, paths, query }) =>
      hostPattern.test(host) &&
      paths.some((pattern) => pattern.test(url.pathname)) &&
      (!query || query(url.searchParams))
    );
  };
  return {
    id,
    name,
    media,
    match,
    async extract(url, options) {
      return ytdlp.extract(url, id, options);
    },
    async download(sourceUrl, formatId, mediaType, options) {
      if (!match(sourceUrl)) throw new Error(`not a ${name} link`);
      return ytdlp.download(sourceUrl, id, formatId, mediaType, options);
    },
  };
}

const services = [
  youtube,
  ytdlpService({
    id: "tiktok",
    name: "tiktok",
    media: ["video", "audio"],
    routes: [
      { host: /^tiktok\.com$/, paths: [/^\/@[^/]+\/video\/\d+\/?$/, /^\/@[^/]+\/photo\/\d+\/?$/, /^\/t\/[\w-]+\/?$/] },
      { host: /^(vm|vt)\.tiktok\.com$/, paths: [/^\/[\w-]+\/?$/] },
    ],
  }),
  insta,
  ytdlpService({
    id: "x",
    name: "x (twitter)",
    media: ["video", "audio"],
    routes: [
      { host: /^(x|twitter|vxtwitter|fxtwitter|fixupx)\.com$/, paths: [/^\/[^/]+\/status\/\d+(\/(video|photo)\/\d+)?\/?$/, /^\/i\/status\/\d+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "reddit",
    name: "reddit",
    media: ["video", "audio"],
    routes: [
      { host: /^(old\.|new\.)?reddit\.com$/, paths: [/^\/r\/[^/]+\/comments\/[a-z0-9]+(\/[^/]*)?\/?$/i, /^\/r\/[^/]+\/s\/[\w]+\/?$/, /^\/comments\/[a-z0-9]+\/?$/i] },
      { host: /^redd\.it$/, paths: [/^\/[a-z0-9]+\/?$/i] },
      { host: /^v\.redd\.it$/, paths: [/^\/[a-z0-9]+\/?$/i] },
    ],
  }),
  ytdlpService({
    id: "soundcloud",
    name: "soundcloud",
    media: ["audio"],
    routes: [
      { host: /^soundcloud\.com$/, paths: [/^\/(?!discover\/|stream\/|search\/|you\/)[^/]+\/(?!(?:sets|likes|tracks|albums|reposts|followers|following|popular-tracks|comments)\/?$)[^/]+\/?$/] },
      { host: /^on\.soundcloud\.com$/, paths: [/^\/[\w]+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "streamable",
    name: "streamable",
    media: ["video", "audio"],
    routes: [{ host: /^streamable\.com$/, paths: [/^\/(e\/|o\/)?[a-z0-9]+\/?$/i] }],
  }),
  ytdlpService({
    id: "vimeo",
    name: "vimeo",
    media: ["video", "audio"],
    routes: [
      { host: /^vimeo\.com$/, paths: [/^\/(channels\/[^/]+\/|groups\/[^/]+\/videos\/|video\/)?\d+(\/[\da-f]+)?\/?$/] },
      { host: /^player\.vimeo\.com$/, paths: [/^\/video\/\d+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "twitch",
    name: "twitch clips",
    media: ["video", "audio"],
    routes: [
      { host: /^clips\.twitch\.tv$/, paths: [/^\/[\w-]+\/?$/] },
      { host: /^twitch\.tv$/, paths: [/^\/[^/]+\/clip\/[\w-]+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "bluesky",
    name: "bluesky",
    media: ["video", "audio"],
    routes: [{ host: /^bsky\.app$/, paths: [/^\/profile\/[^/]+\/post\/[a-z0-9]+\/?$/i] }],
  }),
  ytdlpService({
    id: "dailymotion",
    name: "dailymotion",
    media: ["video", "audio"],
    routes: [
      { host: /^dailymotion\.com$/, paths: [/^\/video\/[a-z0-9]+\/?$/i] },
      { host: /^dai\.ly$/, paths: [/^\/[a-z0-9]+\/?$/i] },
    ],
  }),
  ytdlpService({
    id: "facebook",
    name: "facebook",
    media: ["video", "audio"],
    routes: [
      {
        host: /^(web\.)?facebook\.com$/,
        paths: [/^\/[^/]+\/videos\/(?:[^/]+\/)?\d+\/?$/, /^\/reel\/\d+\/?$/, /^\/share\/[rv]\/[\w]+\/?$/],
      },
      { host: /^(web\.)?facebook\.com$/, paths: [/^\/watch\/?$/], query: (params) => /^\d+$/.test(params.get("v") || "") },
      { host: /^fb\.watch$/, paths: [/^\/[\w-]+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "tumblr",
    name: "tumblr",
    media: ["video", "audio"],
    routes: [
      { host: /^[\w-]+\.tumblr\.com$/, paths: [/^\/post\/\d+/] },
      { host: /^tumblr\.com$/, paths: [/^\/[\w-]+\/\d+/] },
    ],
  }),
  ytdlpService({
    id: "pinterest",
    name: "pinterest",
    media: ["video", "audio"],
    routes: [
      { host: /^([a-z]{2}\.)?pinterest\.[a-z.]+$/, paths: [/^\/pin\/[\w-]+\/?$/] },
      { host: /^pin\.it$/, paths: [/^\/[\w]+\/?$/] },
    ],
  }),
  ytdlpService({
    id: "loom",
    name: "loom",
    media: ["video", "audio"],
    routes: [{ host: /^loom\.com$/, paths: [/^\/(share|embed)\/[\da-f]{32}\/?/] }],
  }),
];

const byId = new Map(services.map((service) => [service.id, service]));

function findService(url) {
  return services.find((service) => service.match(url)) || null;
}

function getService(id) {
  return byId.get(id) || null;
}

module.exports = { services, findService, getService };
