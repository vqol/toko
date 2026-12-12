const test = require("node:test");
const assert = require("node:assert/strict");

const { findService } = require("../server/extractors");
const { selectorFor, validQuality } = require("../server/extractors/ytdlp");
const { getVideoId } = require("../server/extractors/youtube");
const { sanitizeFilename, contentDisposition, contentTypeFor } = require("../server/lib/filename");
const { isPrivateAddress, assertSafeUrl, mediaHosts } = require("../server/lib/net");
const { friendlyError } = require("../server/lib/errors");
const { normalizeUrl } = require("../server/queue");

const serviceOf = (url) => findService(url)?.id ?? null;

test("links route to the right service", () => {
  const cases = {
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ": "youtube",
    "https://youtu.be/dQw4w9WgXcQ": "youtube",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ": "youtube",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ": "youtube",
    "https://www.tiktok.com/@someone/video/7718112158705274132": "tiktok",
    "https://www.instagram.com/reel/C0abcdEFGhi/": "instagram",
    "https://x.com/someone/status/1234567890": "x",
    "https://fixupx.com/someone/status/1234567890": "x",
    "https://www.reddit.com/r/videos/comments/abc123/some_title/": "reddit",
    "https://soundcloud.com/artist/track-name": "soundcloud",
    "https://streamable.com/moo": "streamable",
    "https://vimeo.com/76979871": "vimeo",
    "https://www.loom.com/share/0123456789abcdef0123456789abcdef": "loom",
  };
  for (const [url, id] of Object.entries(cases)) assert.equal(serviceOf(url), id, url);
});

test("links that aren't media are not claimed", () => {
  for (const url of [
    "https://example.com/video.mp4",
    "https://soundcloud.com/artist/sets",
    "https://soundcloud.com/artist/likes",
    "https://www.youtube.com/",
    "https://evil-youtube.com/watch?v=dQw4w9WgXcQ",
  ]) {
    assert.equal(serviceOf(url), null, url);
  }
});

test("youtube ids come out of every link shape", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ",
  ]) {
    assert.equal(getVideoId(url), "dQw4w9WgXcQ", url);
  }
});

test("format selectors fall back instead of failing", () => {
  assert.equal(selectorFor("140", "audio"), "140/bestaudio[ext=m4a]/bestaudio/best");
  assert.equal(selectorFor("18", "av"), "18/best");
  assert.match(selectorFor("137", "video"), /^137\+bestaudio\[ext=m4a\]\/137\+bestaudio\/137\/best$/);
  assert.equal(validQuality("1080"), "1080");
  assert.equal(validQuality("audio"), "audio");
  assert.equal(validQuality("9000"), "auto");
});

test("file names keep unicode and lose what filesystems reject", () => {
  assert.equal(sanitizeFilename('a/b:c*d?"e"<f>|g'), "a／b：c＊d？＂e＂＜f＞｜g");
  assert.equal(sanitizeFilename("  ..hidden  "), "hidden");
  assert.equal(sanitizeFilename("\u0000\u001f"), "download");
  assert.equal(sanitizeFilename("日本語のタイトル"), "日本語のタイトル");
  assert.ok(Buffer.byteLength(sanitizeFilename("é".repeat(500))) <= 200);
  const header = contentDisposition("café (1080p).mp4");
  assert.match(header, /^attachment; filename="caf_ \(1080p\)\.mp4"; filename\*=UTF-8''caf%C3%A9%20%281080p%29\.mp4$/);
  assert.equal(contentTypeFor("x.m4a"), "audio/mp4");
  assert.equal(contentTypeFor("x.weird"), "application/octet-stream");
});

test("private and local addresses are refused", async () => {
  for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "::1", "fc00::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
    assert.ok(isPrivateAddress(address), address);
  }
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"]) {
    assert.ok(!isPrivateAddress(address), address);
  }
  await assert.rejects(assertSafeUrl("file:///etc/passwd", mediaHosts), /protocol/);
  await assert.rejects(assertSafeUrl("https://user:pass@v.redd.it/x", mediaHosts), /credentials/);
  await assert.rejects(assertSafeUrl("https://example.com/x.mp4", mediaHosts), /not allowed/);
});

test("pasted links are cleaned up", () => {
  assert.equal(normalizeUrl("  <https://streamable.com/moo>  "), "https://streamable.com/moo");
  assert.equal(normalizeUrl("[clip](https://streamable.com/moo)"), "https://streamable.com/moo");
  assert.equal(normalizeUrl("www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
});

test("raw yt-dlp errors become readable", () => {
  assert.match(friendlyError(new Error("ERROR: [youtube] x: Sign in to confirm you're not a bot")).error, /youtube/);
  assert.match(friendlyError(new Error("ERROR: Private video")).error, /private|log/);
  assert.equal(typeof friendlyError(new Error("something odd")).error, "string");
});

test("youtube api streams become h264 + aac formats", () => {
  const { toFormats, isInnertubeFormat } = require("../server/extractors/innertube");
  const stream = (itag, extra) => ({ itag, url: "https://x.googlevideo.com/videoplayback", content_length: "1000", bitrate: 1, ...extra });
  const info = {
    streaming_data: {
      adaptive_formats: [
        stream(137, { has_video: true, mime_type: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, fps: 30, bitrate: 4e6 }),
        stream(248, { has_video: true, mime_type: 'video/webm; codecs="vp9"', width: 1920, height: 1080, bitrate: 3e6 }),
        stream(136, { has_video: true, mime_type: 'video/mp4; codecs="avc1.4d401f"', width: 1280, height: 720, fps: 60, bitrate: 2e6 }),
        stream(140, { has_audio: true, mime_type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, audio_track: { id: "en" }, is_original: true }),
        stream(141, { has_audio: true, mime_type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 256000, audio_track: { id: "de" }, is_original: false }),
      ],
    },
  };
  const formats = toFormats(info, "https://youtu.be/x");
  assert.deepEqual(formats.map((f) => f.id), ["it-137-140", "it-136-140", "it-a-140"]);
  assert.equal(formats[1].quality, "720p60");
  assert.equal(formats[0].filesize, 2000);
  assert.deepEqual(toFormats(info, "u", { quality: "720" }).map((f) => f.id), ["it-136-140", "it-a-140"]);
  assert.deepEqual(toFormats(info, "u", { quality: "audio" }).map((f) => f.id), ["it-a-140"]);
  assert.ok(isInnertubeFormat("it-137-140") && isInnertubeFormat("it-a-140"));
  assert.ok(!isInnertubeFormat("137+140") && !isInnertubeFormat("it-a-x"));
});

test("youtube playlist pages yield video ids and the next token", () => {
  const { scanPlaylistPage } = require("../server/extractors/innertube");
  const page = scanPlaylistPage({
    contents: [
      { lockupViewModel: { contentType: "LOCKUP_CONTENT_TYPE_VIDEO", contentId: "dQw4w9WgXcQ" } },
      { lockupViewModel: { contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST", contentId: "PLabc" } },
      { playlistVideoRenderer: { videoId: "jNQXAC9IVRw" } },
      { playlistVideoRenderer: { videoId: "not-an-id" } },
      { continuationItemViewModel: { continuationCommand: { token: "next" } } },
    ],
  });
  assert.deepEqual(page, { ids: ["dQw4w9WgXcQ", "jNQXAC9IVRw"], token: "next" });
});
