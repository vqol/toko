// characters windows refuses in file names, swapped for lookalikes.
const reserved = {
  "<": "＜", ">": "＞", ":": "：", '"': "＂", "/": "／",
  "\\": "＼", "|": "｜", "?": "？", "*": "＊",
};

function sanitizeFilename(value, fallback = "download") {
  let name = String(value || "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[<>:"/\\|?*]/g, (char) => reserved[char])
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  // keep names well under common filesystem limits (bytes, not chars).
  while (Buffer.byteLength(name, "utf8") > 200) name = name.slice(0, -1);
  return name || fallback;
}

// content-disposition with an ascii fallback and the utf-8 name for
// browsers that support rfc 5987.
function contentDisposition(filename) {
  const safe = sanitizeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const contentTypes = {
  mp4: "video/mp4",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function contentTypeFor(filename, fallback = "application/octet-stream") {
  const ext = String(filename).split(".").pop().toLowerCase();
  return contentTypes[ext] || fallback;
}

module.exports = { sanitizeFilename, contentDisposition, contentTypeFor };
