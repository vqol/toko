import { $, $$, playReveal } from "./util.js";
import { settings, onSettingsChange, log } from "./settings.js";
import { getInfo } from "./api.js";
import { FALLBACK_SERVICES, SPLASHES } from "./data.js";
import { initHome, setServices, focusInput, prefill, setTitleSource, refreshTitle } from "./home.js";
import { initSettings, onSettingsShown, initUpdates, renderServiceTable, initDialogs } from "./pages.js";
import { extractLinks } from "./util.js";

const ROUTES = {
  home: "toko · save videos, audio and photos",
  remux: "remux & convert · toko",
  settings: "settings · toko",
  updates: "updates · toko",
  about: "about · toko",
};

let current = null;
let remuxModule = null;

function routeFromHash() {
  const name = location.hash.replace(/^#\/?/, "").split(/[?/]/)[0];
  return name in ROUTES ? name : "home";
}

function show(route) {
  const changed = route !== current;
  current = route;
  for (const view of $$("[data-view]")) view.hidden = view.dataset.view !== route;
  for (const link of $$("[data-route]")) {
    if (link.dataset.route === route) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  refreshTitle();
  if (!changed) return;
  window.scrollTo(0, 0);
  playReveal($(`[data-view="${route}"] [data-reveal]`));
  if (route === "settings") onSettingsShown();
  if (route === "remux" && !remuxModule) {
    remuxModule = import("./remux.js").then((module) => {
      module.initRemux();
      return module;
    });
  }
  if (route === "home" && matchMedia("(hover: hover)").matches) focusInput();
  else $("#main").focus({ preventScroll: true });
}

function showMascot() {
  const img = $("[data-mascot]");
  if (!settings.mascot) {
    img.hidden = true;
    return;
  }
  if (!img.getAttribute("src")) img.src = SPLASHES[Math.floor(Math.random() * SPLASHES.length)];
  img.hidden = false;
}

async function loadInfo() {
  try {
    const info = await getInfo("");
    $("[data-version]").textContent = `v${info.version}`;
    setServices(info.services, info.limits);
    renderServiceTable(info.services);
    log("instance info", info);
  } catch (error) {
    log("couldn't load instance info", error);
  }
}

// links shared to toko (android share sheet, bookmarklets): /?u=<link>
function readSharedLinks() {
  const params = new URLSearchParams(location.search);
  const text = [params.get("u"), params.get("url"), params.get("text")].filter(Boolean).join(" ");
  if (!text) return [];
  history.replaceState(null, "", location.pathname + location.hash);
  return extractLinks(text);
}

function init() {
  setTitleSource(() => ROUTES[current] || ROUTES.home);

  initHome();
  setServices(FALLBACK_SERVICES, null);
  renderServiceTable(FALLBACK_SERVICES);

  initSettings();
  initUpdates();
  initDialogs();
  showMascot();
  onSettingsChange((key) => {
    if (key === "mascot" || key === "*") showMascot();
  });

  window.addEventListener("hashchange", () => show(routeFromHash()));
  show(routeFromHash());

  const shared = readSharedLinks();
  loadInfo().finally(() => {
    if (shared.length) {
      location.hash = "#/";
      prefill(shared);
    }
  });
}

init();
