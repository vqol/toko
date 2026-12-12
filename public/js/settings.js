const KEY = "toko:settings";

export const QUALITIES = [
  { id: "auto", label: "best quality" },
  { id: "2160", label: "up to 2160p" },
  { id: "1440", label: "up to 1440p" },
  { id: "1080", label: "up to 1080p" },
  { id: "720", label: "up to 720p" },
  { id: "480", label: "up to 480p" },
  { id: "360", label: "up to 360p" },
];

export const DEFAULTS = Object.freeze({
  mode: "auto",
  mascot: true,
  quality: "auto",
  autoDownload: true,
  downloadMethod: "page",
  filenameStyle: "detailed",
  metadata: false,
  clipboardHints: true,
  instances: [],
  debug: false,
});

const validators = {
  mode: (v) => v === "auto" || v === "audio",
  quality: (v) => QUALITIES.some((q) => q.id === v),
  downloadMethod: (v) => v === "page" || v === "browser",
  filenameStyle: (v) => ["detailed", "title", "service"].includes(v),
  instances: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
};

function sanitize(raw) {
  const out = { ...DEFAULTS, instances: [] };
  if (!raw || typeof raw !== "object") return out;
  // pre-0.5 kept "audio only" in the quality list.
  if (raw.quality === "audio" && !("mode" in raw)) raw = { ...raw, quality: "auto", mode: "audio" };
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (validators[key]) {
      if (validators[key](value)) out[key] = key === "instances" ? [...new Set(value)].slice(0, 10) : value;
    } else if (typeof value === typeof DEFAULTS[key]) {
      out[key] = value;
    }
  }
  return out;
}

function load() {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) || "null"));
  } catch {
    return sanitize(null);
  }
}

const listeners = new Set();
export const settings = load();

export function setSetting(key, value) {
  if (!(key in DEFAULTS)) return;
  const next = sanitize({ ...settings, [key]: value });
  if (JSON.stringify(next[key]) === JSON.stringify(settings[key])) return;
  settings[key] = next[key];
  persist();
  listeners.forEach((fn) => fn(key, settings[key]));
}

export function resetSettings() {
  const fresh = sanitize(null);
  for (const key of Object.keys(DEFAULTS)) settings[key] = fresh[key];
  persist();
  listeners.forEach((fn) => fn("*", null));
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // storage full or blocked (private mode); settings still work this session.
  }
}

export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// another tab changed settings.
window.addEventListener("storage", (event) => {
  if (event.key !== KEY) return;
  const fresh = load();
  for (const key of Object.keys(DEFAULTS)) settings[key] = fresh[key];
  listeners.forEach((fn) => fn("*", null));
});

// what the server should fetch: audio mode overrides the video quality cap.
export const effectiveQuality = () => (settings.mode === "audio" ? "audio" : settings.quality);

export const log = (...args) => {
  if (settings.debug) console.log("[toko]", ...args);
};
