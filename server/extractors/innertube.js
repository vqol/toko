// youtube through its own api (innertube), the way cobalt does it: ask as
// the ios app, which hands out direct stream urls with no signature to
// decipher, pull them from googlevideo in small range requests so they
// aren't throttled, and merge video and audio with ffmpeg without
// re-encoding. yt-dlp stays as the fallback.

const { spawn } = require("child_process");
const { PassThrough, Readable } = require("stream");
const { ffmpegPath } = require("./ytdlp");

// both app clients hand out direct urls without a po token. visionos is the
// backup for when youtube puts ios behind the bot check on this ip.
const CLIENTS = ["IOS", "VISIONOS"];
const REFRESH_MS = 15 * 60 * 1000;
const CHUNK_SIZE = 8 * 1000 * 1000;
const STARTUP_TIMEOUT_MS = 45000;
const IDLE_TIMEOUT_MS = 60000;
const QUALITY_STEPS = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320];

const STREAM_HEADERS = {
  accept: "*/*",
  origin: "https://www.youtube.com",
  referer: "https://www.youtube.com/",
};

// TOKO_YTDLP_PROXY covers youtube's api too, so a proxy alone (no cookies)
// gets around a blocked server ip. http(s) proxies only.
let dispatcher;
function proxyFetch(input, init = {}) {
  const proxy = process.env.TOKO_YTDLP_PROXY;
  if (!proxy || !/^https?:\/\//i.test(proxy)) return fetch(input, init);
  if (!dispatcher) {
    const { ProxyAgent } = require("undici");
    dispatcher = new ProxyAgent(proxy);
  }
  return fetch(input, { ...init, dispatcher });
}

let client = null;
let clientCreatedAt = 0;
let clientPending = null;

async function getClient() {
  if (client && Date.now() - clientCreatedAt < REFRESH_MS) return client;
  if (!clientPending) {
    clientPending = (async () => {
      const { Innertube, Log } = await import("youtubei.js");
      Log.setLevel(Log.Level.NONE);
      const created = await Innertube.create({ retrieve_player: false, fetch: proxyFetch });
      client = created;
      clientCreatedAt = Date.now();
      return created;
    })().finally(() => {
      clientPending = null;
    });
  }
  return clientPending;
}

// errors that mean the video itself can't be had, so trying yt-dlp after
// is pointless.
class ContentError extends Error {}

async function getInfo(videoId) {
  let lastError;
  for (const name of CLIENTS) {
    try {
      return await getInfoWith(videoId, name);
    } catch (error) {
      if (error instanceof ContentError) throw error;
      lastError = error;
      // a blocked session can stay blocked; start the next one fresh.
      if (/bot|too many/i.test(error.message)) client = null;
    }
  }
  throw lastError;
}

async function getInfoWith(videoId, name) {
  const yt = await getClient();
  let info;
  try {
    info = await yt.getBasicInfo(videoId, { client: name });
  } catch (error) {
    let reason = "";
    try {
      reason = JSON.parse(error?.info || "{}").reason || "";
    } catch {}
    if (/private/i.test(reason)) throw new ContentError("this video is private");
    throw new Error(`youtube api: ${error?.message || error}`);
  }

  const playability = info.playability_status || {};
  const reason = [playability.reason, playability.error_screen?.reason?.text, playability.error_screen?.subreason?.text]
    .filter(Boolean)
    .join(" ");
  if (playability.status !== "OK") {
    if (/bot/i.test(reason)) throw new Error("sign in to confirm you're not a bot");
    if (/private/i.test(reason)) throw new ContentError("this video is private");
    if (playability.status === "AGE_VERIFICATION_REQUIRED" || /age|inappropriate/i.test(reason)) {
      throw new Error("age-restricted: confirm your age");
    }
    if (/country/i.test(reason)) throw new ContentError("not available in your country");
    if (/request limit/i.test(reason)) throw new Error("too many requests");
    throw new Error(`youtube says the video is unavailable${reason ? `: ${reason}` : ""}`);
  }
  if (info.basic_info?.is_live || info.basic_info?.is_upcoming) throw new ContentError("this is a live event");
  // youtube sometimes answers with a stand-in "video unavailable" stub.
  if (info.basic_info?.id && info.basic_info.id !== videoId) throw new Error("youtube returned a different video");
  return info;
}

const shortSide = (format) => Math.min(format.width || Infinity, format.height || Infinity);
const stepFor = (format) => QUALITY_STEPS.find((step) => step >= shortSide(format)) || shortSide(format);

const usable = (format) => format.url && Number(format.content_length) > 0 && !format.drm_families;
const isH264 = (format) => format.has_video && /avc1/.test(format.mime_type || "");
const isAac = (format) => format.has_audio && !format.has_video && /mp4a/.test(format.mime_type || "");

// the original-language aac track, not an ai dub.
function bestAudio(formats) {
  const audio = formats.filter((format) => usable(format) && isAac(format)).sort((a, b) => b.bitrate - a.bitrate);
  return audio.find((format) => !format.audio_track || format.is_original) || audio[0] || null;
}

function qualityLabel(format) {
  const fps = format.fps && format.fps > 30 ? Math.round(format.fps) : "";
  return `${stepFor(format)}p${fps}`;
}

function toFormats(info, sourceUrl, options = {}) {
  const adaptive = info.streaming_data?.adaptive_formats || [];
  const audio = bestAudio(adaptive);
  if (!audio) return [];
  const audioSize = Number(audio.content_length);
  const audioFormat = {
    id: `it-a-${audio.itag}`,
    kind: "audio",
    mediaType: "audio",
    quality: `${Math.round((audio.average_bitrate || audio.bitrate) / 1000)}kbps`,
    ext: "m4a",
    filesize: audioSize,
    filesizeApprox: false,
    source: "youtube",
    sourceUrl,
  };
  if (options.quality === "audio") return [audioFormat];

  // one h264 stream per quality step, the highest bitrate of each.
  const byStep = new Map();
  for (const format of adaptive.filter((f) => usable(f) && isH264(f)).sort((a, b) => b.bitrate - a.bitrate)) {
    const step = stepFor(format);
    if (!byStep.has(step)) byStep.set(step, format);
  }
  let videos = [...byStep.entries()].sort((a, b) => b[0] - a[0]).map(([, format]) => format);
  if (/^\d+$/.test(String(options.quality || ""))) {
    const within = videos.filter((format) => stepFor(format) <= Number(options.quality));
    if (within.length) videos = within;
  }

  const output = videos.slice(0, 5).map((video) => ({
    id: `it-${video.itag}-${audio.itag}`,
    kind: "video",
    mediaType: "video",
    quality: qualityLabel(video),
    width: video.width || null,
    height: video.height || null,
    ext: "mp4",
    codec: "h264",
    filesize: Number(video.content_length) + audioSize,
    filesizeApprox: true,
    source: "youtube",
    sourceUrl,
  }));
  output.push(audioFormat);
  return output;
}

async function extract(videoId, sourceUrl, options = {}) {
  const info = await getInfo(videoId);
  const formats = toFormats(info, sourceUrl, options);
  if (!formats.length) throw new Error("youtube api: no h264 or aac streams");
  const basic = info.basic_info;
  const thumbnails = (basic.thumbnail || []).filter((thumb) => thumb.url);
  return {
    title: (basic.title || "youtube video").trim(),
    author: basic.author ? basic.author.replace(/\s*-\s*topic$/i, "").trim() : null,
    duration: Number.isFinite(basic.duration) ? Math.round(basic.duration) : null,
    thumbnail: thumbnails[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    service: "youtube",
    formats,
  };
}

// read a googlevideo url in ranged pieces. one long request gets throttled
// to playback speed; short ranges come down at full speed.
async function* readChunks(url, size, signal) {
  let read = 0;
  while (read < size) {
    const end = Math.min(read + CHUNK_SIZE, size) - 1;
    let response;
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await proxyFetch(url, { headers: { ...STREAM_HEADERS, range: `bytes=${read}-${end}` }, signal });
        if (response.status === 206 || response.status === 200) break;
        response.body?.cancel().catch(() => {});
        throw new Error(`googlevideo answered ${response.status}`);
      } catch (error) {
        if (signal.aborted || attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
    let received = 0;
    for await (const piece of response.body) {
      received += piece.length;
      yield piece;
    }
    if (!received) throw new Error("googlevideo sent an empty range");
    read += received;
  }
}

function pickFormat(formats, itag, audio) {
  const matches = formats.filter((format) => format.itag === itag && usable(format));
  if (!audio) return matches[0] || null;
  return matches.find((format) => !format.audio_track || format.is_original) || matches[0] || null;
}

function parseFormatId(formatId) {
  const merged = /^it-(\d{1,4})-(\d{1,4})$/.exec(formatId || "");
  if (merged) return { video: Number(merged[1]), audio: Number(merged[2]) };
  const audioOnly = /^it-a-(\d{1,4})$/.exec(formatId || "");
  if (audioOnly) return { video: null, audio: Number(audioOnly[1]) };
  return null;
}

const isInnertubeFormat = (formatId) => Boolean(parseFormatId(formatId));

// stream the merged file. resolves once ffmpeg produces its first bytes, so
// failures before that can still be answered with a json error.
async function download(videoId, formatId, options = {}) {
  const wanted = parseFormatId(formatId);
  if (!wanted) throw new Error("unknown youtube format");
  if (!ffmpegPath) throw new Error("ffmpeg is missing on this server");

  // stream urls expire and are tied to the ip that asked, so ask again.
  const info = await getInfo(videoId);
  const adaptive = info.streaming_data?.adaptive_formats || [];
  const audio = pickFormat(adaptive, wanted.audio, true);
  const video = wanted.video === null ? null : pickFormat(adaptive, wanted.video, false);
  if (!audio || (wanted.video !== null && !video)) throw new Error("youtube no longer offers this format. try again.");

  const controller = new AbortController();
  const inputs = [video, audio].filter(Boolean);
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin"];
  inputs.forEach((_, index) => args.push("-i", `pipe:${index + 3}`));
  if (video) args.push("-map", "0:v:0", "-map", "1:a:0");
  else args.push("-map", "0:a:0");
  args.push("-c", "copy");
  if (options.metadata) {
    const basic = info.basic_info;
    if (basic.title) args.push("-metadata", `title=${basic.title.trim()}`);
    if (basic.author) args.push("-metadata", `artist=${basic.author.replace(/\s*-\s*topic$/i, "").trim()}`);
  }
  args.push("-f", "mp4", "-movflags", "empty_moov+default_base_moof", "-frag_duration", "2000000", "pipe:1");

  const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe", ...inputs.map(() => "pipe")] });

  return new Promise((resolve, reject) => {
    const output = new PassThrough();
    const stderr = [];
    let started = false;
    let settled = false;
    let idleTimer = null;

    const stop = () => {
      controller.abort();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };
    const fail = (error) => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      stop();
      if (!settled) {
        settled = true;
        reject(error);
      } else {
        output.destroy(error);
      }
    };
    const startupTimer = setTimeout(() => fail(new Error("youtube download timed out")), STARTUP_TIMEOUT_MS);
    const bumpIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new Error("download stalled")), IDLE_TIMEOUT_MS);
    };

    output.on("error", () => {});
    output.once("close", () => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      stop();
    });

    inputs.forEach((format, index) => {
      const source = Readable.from(readChunks(format.url, Number(format.content_length), controller.signal));
      const sink = child.stdio[index + 3];
      source.on("error", (error) => {
        if (!controller.signal.aborted) fail(error);
      });
      // ffmpeg can stop reading an input early; that's not an error.
      sink.on("error", () => {});
      source.pipe(sink);
    });

    child.stdout.on("data", (chunk) => {
      if (!started) {
        started = true;
        clearTimeout(startupTimer);
        settled = true;
        resolve(output);
      }
      bumpIdle();
      if (!output.write(chunk)) {
        child.stdout.pause();
        output.once("drain", () => child.stdout.resume());
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr.push(chunk);
      if (stderr.length > 50) stderr.splice(0, stderr.length - 50);
    });
    child.on("error", (error) => fail(error));
    child.on("close", (code, signal) => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      if (output.destroyed) return;
      if (code !== 0) {
        const text = Buffer.concat(stderr).toString("utf8").trim();
        fail(new Error(`ffmpeg failed (${code ?? signal})${text ? `: ${text.slice(-500)}` : ""}`));
      } else if (!started) {
        fail(new Error("ffmpeg finished without producing any media"));
      } else {
        output.end();
      }
    });
  });
}

const VIDEO_ID_RE = /^[\w-]{11}$/;
const MAX_PLAYLIST_PAGES = 30;

// one page of a playlist: its video ids, in order, and the next page's token.
function scanPlaylistPage(data) {
  const page = { ids: [], token: null };
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const lockup = node.lockupViewModel;
    const id =
      node.playlistVideoRenderer?.videoId ||
      node.videoWithContextRenderer?.videoId ||
      (lockup?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO" ? lockup.contentId : null);
    if (typeof id === "string" && VIDEO_ID_RE.test(id)) page.ids.push(id);
    const token = node.continuationCommand?.token || node.nextContinuationData?.continuation;
    if (typeof token === "string") page.token = token;
    for (const value of Object.values(node)) walk(value);
  })(data);
  return page;
}

// playlists through the mobile web client: the desktop layout stops after
// the first hundred videos, mobile pages through all of them.
async function extractPlaylist(listId, { limit = 50 } = {}) {
  const yt = await getClient();
  const browse = async (body) => {
    try {
      return (await yt.actions.execute("/browse", { ...body, client: "MWEB" })).data || {};
    } catch (error) {
      throw new Error(`youtube api: ${error?.message || error}`);
    }
  };

  const first = await browse({ browseId: `VL${listId}` });
  const alert = (first.alerts || []).map((item) => item.alertRenderer).find((item) => item?.type === "ERROR");
  if (alert) {
    const text = (alert.text?.runs || []).map((run) => run.text).join("") || alert.text?.simpleText || "";
    if (/does not exist|private|unavailable/i.test(text)) throw new ContentError("this playlist is private or doesn't exist");
    throw new Error(`youtube api: ${text || "playlist error"}`);
  }

  const ids = [];
  const add = (page) => page.ids.forEach((id) => !ids.includes(id) && ids.push(id));
  let page = scanPlaylistPage(first);
  add(page);
  for (let pages = 1; ids.length < limit && page.token && pages < MAX_PLAYLIST_PAGES; pages += 1) {
    page = scanPlaylistPage(await browse({ continuation: page.token }));
    add(page);
  }
  if (!ids.length) throw new Error("youtube api: no videos in this playlist");

  const title =
    first.metadata?.playlistMetadataRenderer?.title ||
    first.microformat?.microformatDataRenderer?.title?.replace(/\s*-\s*youtube$/i, "") ||
    "playlist";
  return { title, playlist: ids.slice(0, limit).map((id) => ({ url: `https://www.youtube.com/watch?v=${id}` })) };
}

module.exports = { extract, extractPlaylist, scanPlaylistPage, download, isInnertubeFormat, ContentError, toFormats };
