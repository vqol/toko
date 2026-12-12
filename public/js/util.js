export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const escapeMap = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => escapeMap[char]);
}

export function icon(name, cls = "icon sm") {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ${Math.ceil(seconds % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// reserved characters on windows get full-width lookalikes so titles survive.
const reserved = { "<": "＜", ">": "＞", ":": "：", '"': "＂", "/": "／", "\\": "＼", "|": "｜", "?": "？", "*": "＊" };
export function safeFilename(value, fallback = "download") {
  let name = String(value || "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[<>:"/\\|?*]/g, (char) => reserved[char])
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (name.length > 150) name = `${name.slice(0, 150).trim()}…`;
  return name || fallback;
}

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // revoking right away cancels the save in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// pull http(s) links out of arbitrary text (shared text, chat messages).
export function extractLinks(text) {
  const found = String(text || "").match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  return found.map((raw) => {
    let link = raw.replace(/[\].,!?;:'"]+$/, "");
    // drop closing parens that weren't opened inside the link.
    const count = (char) => link.split(char).length - 1;
    while (link.endsWith(")") && count(")") > count("(")) {
      link = link.slice(0, -1).replace(/[\].,!?;:'"]+$/, "");
    }
    return link;
  });
}

let toastId = 0;
export function toast(message, { type = "info", action = null, timeout = 4000 } = {}) {
  const root = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.id = `toast-${++toastId}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const text = document.createElement("span");
  text.className = "text";
  text.textContent = message;
  el.appendChild(text);
  let closing = false;
  const close = () => {
    if (!el.isConnected || closing) return;
    closing = true;
    const out = animate(el, [{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "translateY(8px) scale(0.96)", filter: "blur(3px)" }], { duration: 180, easing: "ease-in" });
    if (out) out.finished.then(() => el.remove(), () => el.remove());
    else el.remove();
  };
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button small primary";
    button.textContent = action.label;
    button.addEventListener("click", () => {
      action.run();
      close();
    });
    el.appendChild(button);
  }
  // keep at most three on screen.
  while (root.children.length >= 3) root.firstElementChild.remove();
  root.appendChild(el);
  animate(el, [{ opacity: 0, transform: "translateY(12px) scale(0.96)", filter: "blur(4px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 320, easing: SPRING });
  if (timeout) setTimeout(close, timeout);
  return close;
}

// ---------- motion ----------
// small, quick transitions. all of them step aside for reduced motion.

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export function animate(el, keyframes, options) {
  if (reducedMotion.matches || !el?.animate) return null;
  return el.animate(keyframes, options);
}

// swap an element's text with a short blur cross-fade.
const swapping = new WeakMap();
export function swapText(el, text) {
  if (!el) return;
  const target = String(text);
  if (swapping.get(el) === target || (!swapping.has(el) && el.textContent === target)) return;
  swapping.set(el, target);
  const out = animate(el, [{ opacity: 1, filter: "blur(0)", transform: "none" }, { opacity: 0, filter: "blur(3px)", transform: "translateY(-3px)" }], { duration: 110, easing: "ease-in" });
  const done = () => {
    if (swapping.get(el) !== target) return;
    swapping.delete(el);
    el.textContent = target;
    animate(el, [{ opacity: 0, filter: "blur(3px)", transform: "translateY(3px)" }, { opacity: 1, filter: "blur(0)", transform: "none" }], { duration: 200, easing: EASE });
  };
  if (out) out.finished.then(done, done);
  else done();
}

// set a number and let it pop in.
export function popText(el, text) {
  if (!el) return;
  const target = String(text);
  if (el.textContent === target) return;
  el.textContent = target;
  if (!target) return;
  animate(el, [{ opacity: 0, transform: "scale(0.6)", filter: "blur(2px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 300, easing: SPRING });
}

export function shake(el) {
  animate(el, [
    { transform: "translateX(0)" },
    { transform: "translateX(-6px)" },
    { transform: "translateX(6px)" },
    { transform: "translateX(-4px)" },
    { transform: "translateX(4px)" },
    { transform: "translateX(-2px)" },
    { transform: "translateX(0)" },
  ], { duration: 380, easing: "ease-out" });
}

// menus grow out of what opened them, and shrink back into it.
export function openPopover(el) {
  el.hidden = false;
  animate(el, [{ opacity: 0, transform: "scale(0.94) translateY(-4px)", filter: "blur(3px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 240, easing: EASE });
}

export function closePopover(el) {
  if (el.hidden) return;
  const out = animate(el, [{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "scale(0.96) translateY(-4px)", filter: "blur(2px)" }], { duration: 140, easing: "ease-in" });
  if (out) out.finished.then(() => { el.hidden = true; }, () => { el.hidden = true; });
  else el.hidden = true;
}

// letters that brighten one after another, for "working on it" labels.
export function shimmerHtml(text) {
  return `<span class="shimmer" aria-label="${escapeHtml(text)}">${[...String(text)]
    .map((char, i) => `<span aria-hidden="true" style="--i:${i}">${char === " " ? "&nbsp;" : escapeHtml(char)}</span>`)
    .join("")}</span>`;
}

// split a heading into words once, then replay their entrance on demand.
export function playReveal(el) {
  if (!el) return;
  if (!el.dataset.split) {
    const words = el.textContent.trim().split(/\s+/);
    el.setAttribute("aria-label", el.textContent.trim());
    el.innerHTML = words
      .map((word, i) => `<span class="word" aria-hidden="true" style="--i:${i}">${escapeHtml(word)}${i < words.length - 1 ? " " : ""}</span>`)
      .join("");
    el.dataset.split = "1";
  }
  el.classList.remove("play");
  void el.offsetWidth;
  el.classList.add("play");
}

// a check mark that draws itself.
export const CHECK_SVG = `<svg class="check-draw" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
