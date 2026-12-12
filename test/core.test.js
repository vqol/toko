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
