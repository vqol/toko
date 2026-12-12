const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PassThrough } = require("stream");

function resolveBundledYtdlp() {
  try {
    const { constants } = require("youtube-dl-exec");
    const directory = path.dirname(constants.YOUTUBE_DL_PATH);
    const candidates = [
      process.platform === "linux" ? path.join(directory, "yt-dlp_linux") : null,
      constants.YOUTUBE_DL_PATH,
    ].filter(Boolean);
    return candidates.find((candidate) => fs.existsSync(candidate)) || null;
  } catch {
    return null;
  }
}

function resolveBundledFfmpeg() {
  try {
    const bundled = require("ffmpeg-static");
    return bundled && fs.existsSync(bundled) ? bundled : null;
  } catch {
    return null;
  }
}

const executable = process.env.TOKO_YTDLP_PATH || resolveBundledYtdlp() || "yt-dlp";
const ffmpegPath = process.env.TOKO_FFMPEG_PATH || resolveBundledFfmpeg();

const configuredTimeout = Number(process.env.TOKO_YTDLP_TIMEOUT_MS || 45000);
// how long yt-dlp may take to return metadata or the first media bytes.
const startupTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 45000;
// a running download is killed if no bytes arrive for this long.
const idleTimeoutMs = 60000;

const runtimeCookieFile = path.join(os.tmpdir(), "toko-ytdlp-cookies.txt");
let cookieFileCache;

function getCookieFile() {
  if (cookieFileCache !== undefined) return cookieFileCache;
  cookieFileCache = null;

  const configuredFile = process.env.TOKO_YTDLP_COOKIES;
  if (configuredFile && fs.existsSync(configuredFile)) {
    cookieFileCache = configuredFile;
    return cookieFileCache;
  }

  const cookieContents = process.env.TOKO_YTDLP_COOKIES_CONTENT;
  const cookieBase64 = process.env.TOKO_YTDLP_COOKIES_BASE64;
  if (!cookieContents && !cookieBase64) return cookieFileCache;

  try {
    const contents = cookieBase64 ? Buffer.from(cookieBase64, "base64").toString("utf8") : cookieContents;
    if (contents && /^\S+\t(TRUE|FALSE)\t/m.test(contents)) {
      fs.writeFileSync(runtimeCookieFile, contents, { mode: 0o600 });
      cookieFileCache = runtimeCookieFile;
    }
  } catch {
    cookieFileCache = null;
  }
  return cookieFileCache;
}

function formatYtdlpError(errorText) {
  const cleaned = errorText
    .split("\n")
    .filter((line) => line.trim() && !/^WARNING:/.test(line))
    .slice(-6)
    .join("\n");
  if (!/sign in to confirm|not a bot/i.test(cleaned)) return cleaned;
  const hint = process.env.VERCEL
    ? "operator hint: youtube rejected the vercel ip. set TOKO_YTDLP_COOKIES_BASE64 and TOKO_YTDLP_PROXY (same network as the cookies), then redeploy."
    : "operator hint: export fresh youtube cookies or set TOKO_YTDLP_PROXY.";
  return `${cleaned}\n\n${hint}`;
}

function commonArgs({ source, playlist = false } = {}) {
  const args = ["--ignore-config", "--no-warnings", "--no-check-formats", "--force-ipv4", "--no-progress"];
  if (!playlist) args.push("--no-playlist");
  if (ffmpegPath) args.push("--ffmpeg-location", ffmpegPath);

  // only opt into impersonation when the deployment asks for it: the bundled
  // binary may not ship curl_cffi, and asking for it then fails every request.
  const impersonate = process.env.TOKO_YTDLP_IMPERSONATE;
  if (source === "tiktok" && impersonate && impersonate !== "false") {
    args.push("--impersonate", impersonate);
  }

  if (source === "youtube") {
    args.push("--js-runtimes", process.env.TOKO_YTDLP_JS_RUNTIME || "node");
    args.push("--remote-components", "ejs:github");
  }

  // serverless functions have no browser profile to read.
  if (process.env.TOKO_YTDLP_BROWSER && !process.env.VERCEL) {
    args.push("--cookies-from-browser", process.env.TOKO_YTDLP_BROWSER);
  }
  const cookieFile = getCookieFile();
  if (cookieFile) args.push("--cookies", cookieFile);
  if (process.env.TOKO_YTDLP_PROXY) args.push("--proxy", process.env.TOKO_YTDLP_PROXY);

  return args;
}

function notFoundError() {
  return new Error(`yt-dlp was not found. install it or set TOKO_YTDLP_PATH (tried ${executable})`);
}

// run yt-dlp to completion and collect stdout.
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      fn(value);
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish(reject, new Error(`yt-dlp timed out after ${Math.ceil(startupTimeoutMs / 1000)}s`));
    }, startupTimeoutMs);

    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => finish(reject, error.code === "ENOENT" ? notFoundError() : error));
    child.on("close", (code, signal) => {
      if (code !== 0) {
        const text = Buffer.concat(stderr).toString("utf8").trim();
        finish(reject, new Error(formatYtdlpError(text) || `yt-dlp exited with ${code ?? signal}`));
        return;
      }
      finish(resolve, Buffer.concat(stdout));
    });
  });
}

// start yt-dlp and resolve with a stream once the first bytes arrive, so
// errors before that point can still be returned as json.
function stream(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
    const output = new PassThrough();
    const stderr = [];
    let started = false;
    let settled = false;
    let idleTimer = null;

    const kill = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };

    const fail = (error) => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      kill();
      if (!settled) {
        settled = true;
        reject(error);
      } else {
        output.destroy(error);
      }
    };

    const startupTimer = setTimeout(() => {
      fail(new Error(`yt-dlp timed out after ${Math.ceil(startupTimeoutMs / 1000)}s`));
    }, startupTimeoutMs);

    const bumpIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new Error("download stalled")), idleTimeoutMs);
    };

    // avoid an unhandled error event before anyone listens.
    output.on("error", () => {});

    child.stdout.on("data", (chunk) => {
      if (!started) {
        started = true;
        clearTimeout(startupTimer);
        if (!settled) {
          settled = true;
          resolve(output);
        }
      }
      bumpIdle();
      if (!output.write(chunk)) {
        child.stdout.pause();
        output.once("drain", () => child.stdout.resume());
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr.push(chunk);
      // keep only the tail; long downloads can log a lot.
      if (stderr.length > 200) stderr.splice(0, stderr.length - 200);
    });

    child.on("error", (error) => fail(error.code === "ENOENT" ? notFoundError() : error));
    child.on("close", (code, signal) => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      if (code !== 0 && !output.destroyed) {
        const text = Buffer.concat(stderr).toString("utf8").trim();
        fail(new Error(formatYtdlpError(text) || `yt-dlp exited with ${code ?? signal}`));
      } else if (!started) {
        fail(new Error("yt-dlp finished without producing any media"));
      } else {
        output.end();
      }
    });

    // the client went away: stop yt-dlp and ffmpeg.
    output.once("close", () => {
      clearTimeout(startupTimer);
      clearTimeout(idleTimer);
      kill();
    });
  });
}

const hasVideo = (format) => Boolean(format.vcodec && format.vcodec !== "none");
const hasAudio = (format) => Boolean(format.acodec && format.acodec !== "none");

// some extractors (soundcloud, some reddit posts) report codecs as unknown.
// treat a format with neither codec known as combined media.
function classify(format, info) {
  const video = hasVideo(format);
  const audio = hasAudio(format);
  if (video || audio) return { video, audio };
  if (format.vcodec === "none" && !format.acodec) return { video: false, audio: true };
  if (format.acodec === "none" && !format.vcodec) return { video: true, audio: false };
  const audioOnlyExt = ["m4a", "mp3", "opus", "ogg", "aac", "wav", "flac"].includes(format.ext);
  if (audioOnlyExt || format.audio_ext && format.audio_ext !== "none" && (!format.video_ext || format.video_ext === "none")) {
    return { video: false, audio: true };
  }
  if (info.extractor_key === "Soundcloud") return { video: false, audio: true };
  return { video: true, audio: true };
}

function estimateFilesize(format, duration) {
  if (Number.isFinite(format.filesize) && format.filesize > 0) {
    return { bytes: format.filesize, approx: false };
  }
  if (Number.isFinite(format.filesize_approx) && format.filesize_approx > 0) {
    return { bytes: format.filesize_approx, approx: true };
  }
  const kbps = format.tbr || format.vbr || format.abr;
  if (Number.isFinite(kbps) && kbps > 0 && Number.isFinite(duration) && duration > 0) {
    return { bytes: Math.round(((kbps * 1000) / 8) * duration), approx: true };
  }
  return { bytes: null, approx: false };
}

function videoQuality(format) {
  // name vertical videos by their short side too: 720×1280 is "720p".
  const height = format.width && format.height ? Math.min(format.width, format.height) : format.height || null;
  if (!height) return format.format_note || format.resolution || "video";
  const fps = format.fps && format.fps > 30 ? Math.round(format.fps) : "";
  return `${height}p${fps}`;
}

function codecName(vcodec) {
  const value = String(vcodec || "").toLowerCase();
  if (/^(avc|h264)/.test(value)) return "h264";
  if (/^(hev|hvc|h265|bytevc1)/.test(value)) return "h265";
  if (/^vp0?9/.test(value)) return "vp9";
  if (/^av0?1/.test(value)) return "av1";
  return null;
}

function audioQuality(format) {
  const kbps = Math.round(format.abr || format.tbr || 0);
  return kbps ? `${kbps}kbps` : "audio";
}

const qualityValues = new Set(["auto", "audio", "2160", "1440", "1080", "720", "480", "360"]);
function validQuality(value) {
  return qualityValues.has(value) ? value : "auto";
}

// pick a short, deduplicated list of formats: one per video height (with
// audio when possible) and the best audio track.
function toFormats(info, source, sourceUrl, options = {}) {
  const quality = validQuality(options.quality);
  const all = (info.formats || [])
    .filter((format) => format.format_id && (format.url || format.manifest_url || format.fragments))
    .filter((format) => !/storyboard|mhtml/i.test(`${format.format_note || ""} ${format.ext || ""}`))
    .filter((format) => format.protocol !== "mhtml")
    .map((format) => ({ format, ...classify(format, info) }))
    .filter(({ video, audio }) => video || audio);

  const anySeparateAudio = all.some(({ video, audio }) => audio && !video);
  const videos = all.filter(({ video }) => video);
  const audios = all.filter(({ video, audio }) => audio && !video);

  const byHeight = new Map();
  for (const entry of videos) {
    const key = entry.format.height || videoQuality(entry.format);
    const current = byHeight.get(key);
    // a video stream can be merged with separate audio; one with audio
    // already inside needs no merge. otherwise prefer mp4/h264 for
    // compatibility, then higher bitrate.
    const score = (e) =>
      (e.audio || anySeparateAudio ? 4 : 0) +
      (e.format.ext === "mp4" ? 2 : 0) +
      (/^(avc|h264)/i.test(e.format.vcodec || "") ? 1 : 0);
    if (
      !current ||
      score(entry) > score(current) ||
      (score(entry) === score(current) && (entry.format.tbr || 0) > (current.format.tbr || 0))
    ) {
      byHeight.set(key, entry);
    }
  }

  let videoFormats = [...byHeight.values()].sort(
    (a, b) => (b.format.height || 0) - (a.format.height || 0) || (b.format.tbr || 0) - (a.format.tbr || 0)
  );
  if (/^\d+$/.test(quality)) {
    const limit = Number(quality);
    const within = videoFormats.filter(({ format }) => !format.height || format.height <= limit);
    if (within.length) videoFormats = within;
  }

  const bestAudio = audios.slice().sort((a, b) => {
    const m4a = (e) => (e.format.ext === "m4a" ? 1 : 0);
    return (b.format.abr || b.format.tbr || 0) - (a.format.abr || a.format.tbr || 0) || m4a(b) - m4a(a);
  })[0];
  const audioTrackKbps = bestAudio ? bestAudio.format.abr || bestAudio.format.tbr || 128 : 128;

  const output = [];
  const pushVideo = ({ format, audio }) => {
    let size = estimateFilesize(format, info.duration);
    if (!audio && size.bytes && Number.isFinite(info.duration)) {
      size = { bytes: size.bytes + Math.round(((audioTrackKbps * 1000) / 8) * info.duration), approx: true };
    }
    output.push({
      id: String(format.format_id),
      kind: "video",
      // "video" means the stream needs audio merged in, "av" already has it.
      mediaType: audio ? "av" : "video",
      quality: videoQuality(format),
      width: format.width || null,
      height: format.height || null,
      ext: "mp4",
      codec: codecName(format.vcodec),
      filesize: size.bytes,
      filesizeApprox: size.approx,
      source,
      sourceUrl,
    });
  };
  const pushAudio = ({ format }) => {
    const size = estimateFilesize(format, info.duration);
    output.push({
      id: String(format.format_id),
      kind: "audio",
      mediaType: "audio",
      quality: audioQuality(format),
      ext: "m4a",
      filesize: size.bytes,
      filesizeApprox: size.approx,
      source,
      sourceUrl,
    });
  };

  if (quality === "audio") {
    if (bestAudio) pushAudio(bestAudio);
    // fall back to video when a source has no separate audio track.
    else videoFormats.slice(0, 1).forEach(pushVideo);
  } else {
    videoFormats.slice(0, 5).forEach(pushVideo);
    if (bestAudio) pushAudio(bestAudio);
  }
  return output;
}

function thumbnailOf(info) {
  if (info.thumbnail) return info.thumbnail;
  const thumbs = (info.thumbnails || []).filter((thumb) => thumb.url);
  return thumbs.length ? thumbs[thumbs.length - 1].url : null;
}

async function readInfo(url, source) {
  const stdout = await run([
    ...commonArgs({ source }),
    "--playlist-items",
    "1",
    "--dump-single-json",
    "--skip-download",
    "--",
    url,
  ]);
  let info;
  try {
    info = JSON.parse(stdout.toString("utf8"));
  } catch {
    throw new Error("yt-dlp returned invalid metadata");
  }
  // posts with several videos come back as a playlist; use the first one.
  if (!info.formats && Array.isArray(info.entries)) {
    const first = info.entries.find((entry) => entry && entry.formats);
    if (first) info = { ...first, title: first.title || info.title, thumbnail: first.thumbnail || info.thumbnail };
  }
  return info;
}

async function extract(url, source, options = {}) {
  const info = await readInfo(url, source);
  if (info.is_live || info.live_status === "is_live" || info.live_status === "is_upcoming") {
    throw new Error("this is a live event");
  }
  const formats = toFormats(info, source, url, options);
  if (!formats.length) throw new Error("yt-dlp found no downloadable formats");
  return {
    title: info.title || info.fulltitle || `${source} media`,
    author: info.uploader || info.channel || info.creator || null,
    duration: Number.isFinite(info.duration) ? Math.round(info.duration) : null,
    thumbnail: thumbnailOf(info),
    service: source,
    formats,
  };
}

async function extractPlaylist(url, source, { limit = 50 } = {}) {
  const stdout = await run([
    ...commonArgs({ source, playlist: true }),
    "--flat-playlist",
    "--playlist-end",
    String(limit),
    "--dump-single-json",
    "--skip-download",
    "--",
    url,
  ]);
  let info;
  try {
    info = JSON.parse(stdout.toString("utf8"));
  } catch {
    throw new Error("yt-dlp returned invalid playlist metadata");
  }
  const entries = (info.entries || [])
    .filter((entry) => entry && typeof entry.id === "string" && /^[\w-]{11}$/.test(entry.id))
    .slice(0, limit)
    .map((entry) => ({ url: `https://www.youtube.com/watch?v=${entry.id}` }));
  if (!entries.length) throw new Error("yt-dlp found no videos in this playlist");
  return { title: info.title || "playlist", playlist: entries };
}

const safeFormatId = (value) => (typeof value === "string" && /^[\w.+-]{1,64}$/.test(value) ? value : null);

function selectorFor(formatId, mediaType, quality) {
  const id = safeFormatId(formatId);
  if (mediaType === "audio") {
    return id ? `${id}/bestaudio[ext=m4a]/bestaudio/best` : "bestaudio[ext=m4a]/bestaudio/best";
  }
  if (id && mediaType === "av") return `${id}/best`;
  if (id) return `${id}+bestaudio[ext=m4a]/${id}+bestaudio/${id}/best`;
  if (/^\d+$/.test(quality || "")) {
    const h = Number(quality);
    return `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`;
  }
  return "bestvideo*+bestaudio/best";
}

async function download(url, source, formatId, mediaType, options = {}) {
  const args = [
    ...commonArgs({ source }),
    "--format",
    selectorFor(formatId, mediaType, options.quality),
    "--merge-output-format",
    "mp4",
    "--output",
    "-",
    "--downloader",
    "ffmpeg",
    "--downloader-args",
    "ffmpeg_o:-f mp4 -movflags empty_moov+default_base_moof -frag_duration 2000000",
    "--no-part",
    "--no-continue",
    "--playlist-items",
    "1",
  ];
  if (options.metadata === true) args.push("--embed-metadata");
  try {
    return await stream([...args, "--", url]);
  } catch (error) {
    // signed cdn links (tiktok especially) sometimes reject the first
    // attempt. one retry with fresh links fixes most of those.
    if (/not found|timed out|unavailable|private|sign in/i.test(error.message)) throw error;
    return stream([...args, "--", url]);
  }
}

module.exports = { extract, extractPlaylist, download, toFormats, selectorFor, validQuality, ffmpegPath };
