import { $, $$, escapeHtml, toast } from "./util.js";
import { settings, setSetting, resetSettings, onSettingsChange } from "./settings.js";
import { getInfo, normalizeInstance } from "./api.js";
import { RELEASES } from "./data.js";

// ---------- settings ----------

const instanceState = new Map(); // origin -> { state: "checking"|"ok"|"bad", text }

function renderFilenamePreview() {
  const example = { detailed: "never gonna give you up (1080p).mp4", title: "never gonna give you up.mp4", service: "never gonna give you up (1080p, youtube).mp4" };
  $("#filenamePreview").textContent = `for example: ${example[settings.filenameStyle]}`;
}

function renderInstances() {
  const list = $("#instanceList");
  if (!settings.instances.length) {
    list.innerHTML = `<li class="hint">no fallback instances yet.</li>`;
    return;
  }
  list.innerHTML = settings.instances
    .map((origin, index) => {
      const info = instanceState.get(origin);
      const cls = info?.state === "ok" ? "ok" : info?.state === "bad" ? "bad" : "";
      return `<li class="instance">
        <span class="url" title="${escapeHtml(origin)}">${escapeHtml(origin)}</span>
        <span class="state ${cls}">${escapeHtml(info?.text || "")}</span>
        <button class="icon-button" type="button" data-remove="${index}" aria-label="remove ${escapeHtml(origin)}" title="remove">
          <svg class="icon sm" aria-hidden="true"><use href="#i-x"/></svg>
        </button>
      </li>`;
    })
    .join("");
}

async function checkInstance(origin) {
  instanceState.set(origin, { state: "checking", text: "checking…" });
  renderInstances();
  try {
    const info = await getInfo(origin);
    if (info?.name !== "toko") throw new Error("not a toko instance");
    instanceState.set(origin, { state: "ok", text: `online · v${info.version}` });
    renderInstances();
    return info;
  } catch {
    instanceState.set(origin, { state: "bad", text: "unreachable" });
    renderInstances();
    return null;
  }
}

function syncControls() {
  for (const input of $$("[data-setting]")) {
    const key = input.dataset.setting;
    if (input.type === "checkbox") input.checked = Boolean(settings[key]);
    else input.value = settings[key];
  }
  renderFilenamePreview();
  renderInstances();
}

export function initSettings() {
  for (const input of $$("[data-setting]")) {
    const key = input.dataset.setting;
    input.addEventListener("change", () => setSetting(key, input.type === "checkbox" ? input.checked : input.value));
  }

  $("#instanceList").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-remove]");
    if (!button) return;
    const next = settings.instances.filter((_, i) => i !== Number(button.dataset.remove));
    setSetting("instances", next);
  });

  $("#instanceForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("#instanceInput");
    const origin = normalizeInstance(input.value);
    if (!origin) {
      toast("that doesn't look like a web address. include https://", { type: "error" });
      input.focus();
      return;
    }
    if (origin === location.origin) {
      toast("that's this instance. add a different one.", { type: "error" });
      return;
    }
    if (settings.instances.includes(origin)) {
      toast("that instance is already in the list.");
      return;
    }
    if (settings.instances.length >= 10) {
      toast("you can add up to 10 instances.", { type: "error" });
      return;
    }
    setSetting("instances", [...settings.instances, origin]);
    input.value = "";
    const info = await checkInstance(origin);
    if (!info) toast("added, but it isn't answering right now.", { type: "error" });
  });

  $("#resetSettings").addEventListener("click", () => {
    if (!confirm("reset all settings to their defaults?")) return;
    resetSettings();
    toast("settings reset");
  });

  onSettingsChange(syncControls);

  syncControls();
}

export function onSettingsShown() {
  for (const origin of settings.instances) {
    if (!instanceState.has(origin) || instanceState.get(origin).state === "bad") checkInstance(origin);
  }
}

// ---------- updates ----------

export function initUpdates() {
  $("#releases").innerHTML = RELEASES.map((release) => `
    <li class="release">
      <div class="release-meta"><strong>v${escapeHtml(release.version)}</strong><time datetime="${escapeHtml(release.date)}">${escapeHtml(release.date)}</time></div>
      <div>
      <h2>${escapeHtml(release.title)}</h2>
      <ul>${release.changes.map((change) => `<li>${escapeHtml(change)}</li>`).join("")}</ul>
      ${release.image ? `<button class="release-img" type="button" data-image="${escapeHtml(release.image)}" aria-label="view the v${escapeHtml(release.version)} image larger"><img src="${escapeHtml(release.image)}" alt="" loading="lazy"></button>` : ""}
      </div>
    </li>`).join("");

  const dialog = $("#imageDialog");
  $("#releases").addEventListener("click", (event) => {
    const button = event.target.closest("[data-image]");
    if (!button) return;
    $("#imageDialogImg").src = button.dataset.image;
    dialog.showModal();
  });
}

// ---------- about ----------

const MEDIA_LABEL = { video: "videos", audio: "audio", photo: "photos", playlists: "playlists" };

export function renderServiceTable(services) {
  $("#serviceTable").innerHTML = services
    .map((service) => `<tr><td>${escapeHtml(service.name)}</td><td>${escapeHtml((service.media || []).map((m) => MEDIA_LABEL[m] || m).join(", "))}</td></tr>`)
    .join("");
}

// close buttons and backdrop clicks for every dialog.
export function initDialogs() {
  for (const dialog of $$("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-close]") || event.target === dialog) dialog.close();
    });
  }
}
