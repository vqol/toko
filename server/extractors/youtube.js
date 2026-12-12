const ytdlp = require("./ytdlp");
const innertube = require("./innertube");

const VIDEO_ID_RE = /^[\w-]{11}$/;
const PLAYLIST_ID_RE = /^[\w-]{10,64}$/;

function parse(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

function hostOf(url) {
  return url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
}

function getVideoId(value) {
  const url = parse(value);
  if (!url) return null;
  const host = hostOf(url);
  const parts = url.pathname.split("/").filter(Boolean);
  let id = null;
  if (host === "youtu.be") {
    id = parts[0];
  } else if (host === "youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["shorts", "embed", "live", "v"].includes(parts[0])) id = parts[1];
  }
  return id && VIDEO_ID_RE.test(id) ? id : null;
}

function getPlaylistId(value) {
  const url = parse(value);
  if (!url) return null;
  const host = hostOf(url);
  if (host !== "youtube.com" && host !== "music.youtube.com") return null;
  const list = url.searchParams.get("list");
  return list && PLAYLIST_ID_RE.test(list) ? list : null;
}

function match(url) {
  return Boolean(getVideoId(url) || getPlaylistId(url));
}

async function extract(url, options = {}) {
  const videoId = getVideoId(url);
  // a watch link that also carries a playlist downloads just the video.
  if (!videoId) {
    const list = getPlaylistId(url);
    if (!list) throw new Error("not a youtube link");
    const limit = options.playlistLimit;
    // mixes and some album lists aren't viewable through the api; yt-dlp can.
    try {
      return await innertube.extractPlaylist(list, { limit });
    } catch (error) {
      if (error instanceof innertube.ContentError) throw error;
      return ytdlp.extractPlaylist(`https://www.youtube.com/playlist?list=${list}`, "youtube", { limit });
    }
  }
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  // youtube's own api first, like cobalt. yt-dlp if that doesn't work out.
  try {
    return await innertube.extract(videoId, watchUrl, options);
  } catch (error) {
    if (error instanceof innertube.ContentError) throw error;
    try {
      return await ytdlp.extract(watchUrl, "youtube", options);
    } catch (fallbackError) {
      fallbackError.message = `${fallbackError.message} (youtube api: ${error.message})`;
      throw fallbackError;
    }
  }
}

async function download(sourceUrl, formatId, mediaType, options) {
  const videoId = getVideoId(sourceUrl);
  if (!videoId) throw new Error("not a youtube video link");
  if (innertube.isInnertubeFormat(formatId)) return innertube.download(videoId, formatId, options);
  return ytdlp.download(`https://www.youtube.com/watch?v=${videoId}`, "youtube", formatId, mediaType, options);
}

module.exports = { id: "youtube", name: "youtube", media: ["video", "audio", "playlists"], match, extract, download, getVideoId };
