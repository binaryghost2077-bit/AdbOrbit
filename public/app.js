"use strict";

const state = {
  devices: [],
  selected: new Set(),
  packages: [],
  packagesSerial: null,
  checkedPackages: new Set(),
  profiles: [],
  resultLog: [],
  scrcpyRunning: [],
  emulators: { sdk: null, avds: [], images: [], imagesNote: null, toolsLoading: false },
  mcpInfo: null,
};

const $ = (id) => document.getElementById(id);

const consoleState = { lastError: "" };

const STATE_LABELS = {
  device: "verbunden",
  offline: "offline",
  unauthorized: "nicht autorisiert",
  authorizing: "wird autorisiert",
  recovery: "Recovery",
  sideload: "Sideload",
  bootloader: "Bootloader",
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function showMessage(box, text, kind = "err") {
  box.textContent = "";
  box.append(el("p", "msg " + kind, text));
  if (kind === "err" && text) consoleError(text);
}

async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}

// ---------- pages ----------

const PAGE_TITLES = {
  devices: "Geräte",
  info: "Info lesen",
  shell: "ADB-Shell",
  install: "APK installieren",
  packages: "Pakete verwalten",
  profiles: "Paketprofile",
  reboot: "Neustart",
  screenshot: "Screenshot",
  push: "Push",
  pull: "Pull",
  logcat: "Logcat",
  scrcpy: "Bildschirm spiegeln",
  wireless: "Wireless-ADB",
  emulators: "Emulatoren",
  mcp: "MCP-Verbindung",
  export: "Ergebnisse exportieren",
};

function pageFromHash() {
  const m = /^#\/([a-z]+)/.exec(location.hash || "");
  const key = m ? m[1] : "devices";
  return document.querySelector(`.page[data-page="${key}"]`) ? key : "devices";
}

function scrollActiveNavIntoView(link) {
  const nav = $("page-nav");
  if (!nav || !link) return;
  const navRect = nav.getBoundingClientRect();
  const linkRect = link.getBoundingClientRect();
  const pad = 12;
  if (linkRect.left >= navRect.left + pad && linkRect.right <= navRect.right - pad) return;
  const target = nav.scrollLeft + (linkRect.left - navRect.left) - (nav.clientWidth - linkRect.width) / 2;
  const max = Math.max(0, nav.scrollWidth - nav.clientWidth);
  nav.scrollLeft = Math.max(0, Math.min(max, target));
}

function showPage() {
  const page = pageFromHash();
  for (const section of document.querySelectorAll(".page")) {
    section.hidden = section.dataset.page !== page;
  }
  for (const link of document.querySelectorAll("[data-page-link]")) {
    const active = link.dataset.pageLink === page;
    link.classList.toggle("active", active);
    if (active) {
      link.setAttribute("aria-current", "page");
      scrollActiveNavIntoView(link);
    } else {
      link.removeAttribute("aria-current");
    }
  }
  document.title = `${PAGE_TITLES[page] || "AdbOrbit"} – AdbOrbit`;
  if (page === "mcp") void loadMcpStatus();
}

window.addEventListener("hashchange", showPage);

// ---------- console at the bottom ----------

function timeText(ms = Date.now()) {
  return new Date(ms).toLocaleTimeString("de-DE", { hour12: false });
}

const consoleOps = new Map();
const MESSAGES_OP_ID = "__messages";
const MAX_CONSOLE_OPS = 6;
const CONSOLE_STATUS_LABELS = { running: "läuft", ok: "fertig", error: "Fehler", cancelled: "abgebrochen" };

function clampPercent(percent) {
  return Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
}

function appendConsoleLine(op, text, level = "info", percent = null) {
  const row = el("div", "console-line " + level);
  row.append(el("span", "console-time", timeText()));
  if (percent !== null) row.append(el("span", "console-pct", `${clampPercent(percent)} %`));
  row.append(el("span", "console-text", text));
  op.logEl.append(row);
  while (op.logEl.children.length > 250) op.logEl.removeChild(op.logEl.firstChild);
  op.logEl.scrollTop = op.logEl.scrollHeight;
}

function updateConsoleSummary() {
  const summary = $("console-summary");
  const ops = [...consoleOps.values()].filter((op) => op.id !== MESSAGES_OP_ID);
  const active = ops.filter((op) => op.status === "running");
  const narrow = window.innerWidth <= 760;
  let text;
  if (active.length === 0) {
    const last = ops.reduce((best, op) => (!best || (op.finishedAt || 0) >= (best.finishedAt || 0) ? op : best), null);
    if (!last) {
      text = "Bereit.";
    } else {
      const state = last.status === "ok" ? "fertig" : last.status === "error" ? "Fehler" : "abgebrochen";
      text = narrow
        ? `Zuletzt: ${last.percent} % (${state})`
        : `Keine Aktion läuft. Zuletzt: ${last.title} – ${last.percent} % (${state})`;
    }
  } else if (narrow) {
    const percents = active.map((op) => `${op.percent} %`).join(" · ");
    text = `${active.length} ${active.length === 1 ? "Aktion" : "Aktionen"}: ${percents}`;
  } else {
    const parts = active.map((op) => `${op.title} – ${op.percent} %`).join(" · ");
    text = `${active.length} ${active.length === 1 ? "Aktion läuft" : "Aktionen laufen"}: ${parts}`;
  }
  summary.textContent = text;
  summary.title = text;
}

function createConsoleOpNode(op) {
  const isMessages = op.id === MESSAGES_OP_ID;
  const node = el("section", "console-op" + (isMessages ? " messages" : ""));
  node.dataset.opId = op.id;
  node.dataset.status = op.status;

  const head = el("div", "console-op-head");
  const title = el("strong", "console-op-title", op.title);
  title.title = op.title;
  head.append(title);

  // Only the messages block has no progress bar, percent or status.
  if (!isMessages) {
    const progress = el("div", "console-op-progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", `Fortschritt ${op.title}`);
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", "100");
    progress.setAttribute("aria-valuenow", String(op.percent));
    const bar = el("div", "console-op-bar");
    progress.append(bar);
    op.barEl = bar;
    op.progressEl = progress;
    op.pctEl = el("span", "console-op-percent", `${op.percent} %`);
    op.stateEl = el("span", "console-op-state", CONSOLE_STATUS_LABELS[op.status] || "");
    head.append(progress, op.pctEl, op.stateEl);
  }

  const log = el("div", "console-op-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  log.setAttribute("aria-label", `Ausgabe ${op.title}`);
  node.append(head, log);

  op.node = node;
  op.logEl = log;
  $("console-ops").append(node);
}

// Percent and status belong to action blocks only, never to the messages block.
function setConsoleOpPercent(op, percent) {
  const value = clampPercent(percent);
  op.percent = value;
  op.barEl.style.width = `${value}%`;
  op.pctEl.textContent = `${value} %`;
  op.progressEl.setAttribute("aria-valuenow", String(value));
}

function setConsoleOpStatus(op, status) {
  op.status = status;
  op.node.dataset.status = status;
  op.stateEl.textContent = CONSOLE_STATUS_LABELS[status] || "";
}

function orderConsoleOps() {
  // Running actions first, then finished ones, then the messages block.
  // The sort is stable, so blocks with the same rank keep their start order.
  const rank = (op) => (op.id === MESSAGES_OP_ID ? 2 : op.status === "running" ? 0 : 1);
  const root = $("console-ops");
  const ordered = [...consoleOps.values()].sort((a, b) => rank(a) - rank(b));
  const current = [...root.children];
  if (ordered.length === current.length && ordered.every((op, index) => op.node === current[index])) return;
  for (const op of ordered) root.append(op.node);
  // Moving a block resets the scroll position inside its log. Keep the newest line in view.
  for (const op of ordered) op.logEl.scrollTop = op.logEl.scrollHeight;
}

function pruneConsoleOps() {
  const entries = [...consoleOps.values()].filter((op) => op.id !== MESSAGES_OP_ID);
  let overflow = entries.length - MAX_CONSOLE_OPS;
  if (overflow <= 0) return;
  for (const op of entries) {
    if (overflow <= 0) break;
    if (op.status === "running") continue;
    if (op.node) op.node.remove();
    consoleOps.delete(op.id);
    overflow--;
  }
}

/** Start a new block in the console. Each action gets its own id, bar, percent and log. */
function consoleStart(title, percent = 0, id = newOpId()) {
  pruneConsoleOps();
  const op = { id, title, percent: clampPercent(percent), status: "running" };
  consoleOps.set(id, op);
  createConsoleOpNode(op);
  appendConsoleLine(op, `▶ ${title}`, "start", op.percent);
  orderConsoleOps();
  updateConsoleSummary();
  $("console-ops").scrollLeft = 0;
  return id;
}

// Updates and finishes only apply to an action started with consoleStart.
function consoleOpUpdate(opId, percent, message, level = "info") {
  const op = consoleOps.get(opId);
  if (!op) return;
  setConsoleOpPercent(op, percent);
  appendConsoleLine(op, message, level, op.percent);
  updateConsoleSummary();
}

function updateConsoleOpPercent(opId, percent) {
  const op = consoleOps.get(opId);
  if (!op) return;
  setConsoleOpPercent(op, percent);
  updateConsoleSummary();
}

function finishConsoleOp(opId, status, message) {
  const op = consoleOps.get(opId);
  if (!op) return;
  setConsoleOpPercent(op, 100);
  setConsoleOpStatus(op, status);
  op.finishedAt = Date.now();
  const level = status === "error" ? "err" : status === "ok" ? "ok" : "info";
  const icon = status === "ok" ? "✔" : status === "error" ? "✖" : "■";
  appendConsoleLine(op, `${icon} ${message}`, level, 100);
  orderConsoleOps();
  updateConsoleSummary();
}

function consoleOpFinish(opId, ok, message) {
  finishConsoleOp(opId, ok ? "ok" : "error", message);
}

function consoleOpCancel(opId, message) {
  finishConsoleOp(opId, "cancelled", message);
}

function consoleOpAbort(opId, label, message) {
  rememberConsoleError(message);
  finishConsoleOp(opId, "error", `${label}: ${message}`);
}

function getMessagesOp() {
  let op = consoleOps.get(MESSAGES_OP_ID);
  if (!op) {
    op = { id: MESSAGES_OP_ID, title: "Meldungen", percent: null, status: "idle" };
    consoleOps.set(MESSAGES_OP_ID, op);
    createConsoleOpNode(op);
    orderConsoleOps();
  }
  return op;
}

function rememberConsoleError(text) {
  consoleState.lastError = text;
  setTimeout(() => {
    if (consoleState.lastError === text) consoleState.lastError = "";
  }, 1500);
}

function consoleError(text) {
  if (!text || text === consoleState.lastError) return;
  rememberConsoleError(text);
  appendConsoleLine(getMessagesOp(), text, "err", null);
}

function consoleInfo(text) {
  appendConsoleLine(getMessagesOp(), text, "info", null);
}

function clearConsole() {
  let active = 0;
  for (const [id, op] of [...consoleOps]) {
    // Running actions stay, only their log is cleared. Messages are removed too.
    if (id !== MESSAGES_OP_ID && op.status === "running") {
      op.logEl.textContent = "";
      active++;
    } else {
      op.node.remove();
      consoleOps.delete(id);
    }
  }
  updateConsoleSummary();
  if (active === 0) consoleInfo("Konsole geleert.");
}

function newOpId() {
  if (globalThis.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `op-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function logServerEvent(opId, ev, mapPercent = null) {
  const raw = typeof ev.percent === "number" ? ev.percent : 0;
  const percent = mapPercent ? mapPercent(raw) : raw;
  const text = ev.detail ? `${ev.message} – ${ev.detail}` : ev.message;
  const level = ev.level === "error" ? "err" : ev.level === "ok" ? "ok" : ev.level === "start" ? "start" : "info";
  consoleOpUpdate(opId, percent, text, level);
}

/** Fetch the new progress events for one action. Errors here never stop the action itself. */
async function pollProgress(opId, state, onEvent) {
  try {
    const res = await fetch(`/api/progress?op=${encodeURIComponent(opId)}&since=${state.since}`);
    if (!res.ok) return;
    const snap = await res.json();
    for (const ev of snap.events || []) {
      const seq = Number(ev.seq) || 0;
      if (seq <= state.since) continue;
      state.since = seq;
      onEvent(ev);
    }
  } catch {
    // Progress polling is optional. The action reports its own errors.
  }
}

/** Run one request and poll its progress events while it runs. */
async function runTracked(opId, fn, onEvent) {
  const state = { since: 0 };
  const timer = setInterval(() => {
    void pollProgress(opId, state, onEvent);
  }, 250);
  await pollProgress(opId, state, onEvent);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    await pollProgress(opId, state, onEvent);
  }
}

async function trackedJson(opId, url, options = {}) {
  return runTracked(
    opId,
    async () => {
      const res = await fetch(url, {
        ...options,
        headers: { ...(options.headers || {}), "X-AdbOrbit-Op": opId },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
      return data;
    },
    (ev) => logServerEvent(opId, ev),
  );
}

function uploadFileWithProgress(opId, url, file, onUploadProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("X-AdbOrbit-Op", opId);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onUploadProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Fehler ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Netzwerkfehler beim Hochladen."));
    xhr.send(file);
  });
}

async function trackedUpload(opId, url, file, label) {
  const mapPercent = (p) => 25 + (Number(p) || 0) * 0.75;
  const sizeText = file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(file.size / 1024)} KB`;
  let lastBucket = -1;
  const onUploadProgress = (fraction) => {
    const local = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    const overall = Math.round((local / 100) * 25);
    const bucket = Math.floor(local / 25);
    if (bucket !== lastBucket) {
      lastBucket = bucket;
      consoleOpUpdate(opId, overall, `${label || file.name}: ${local} % gesendet (${sizeText})`, "info");
    } else {
      updateConsoleOpPercent(opId, overall);
    }
  };
  consoleOpUpdate(opId, 0, `${label || file.name}: 0 % gesendet (${sizeText})`, "info");
  return runTracked(opId, () => uploadFileWithProgress(opId, url, file, onUploadProgress), (ev) => logServerEvent(opId, ev, mapPercent));
}

// ---------- console blocks of actions started by MCP ----------

const MCP_CONSOLE_ORIGIN = "mcp";
const MCP_CONSOLE_POLL_MS = 500;
const mcpConsoleStart = Date.now();
const mcpConsoleOps = new Map();

/** Show one MCP action in the console: running progress, log lines and the final result. */
function applyMcpConsoleOp(snap) {
  const id = snap && snap.op;
  if (!id) return;
  const known = mcpConsoleOps.get(id);
  if (known && known.done) return;
  if (!known) {
    // Finished actions from before this page was loaded are not shown again.
    if (snap.done && (Number(snap.updatedAt) || 0) < mcpConsoleStart) return;
    consoleStart(snap.title || "MCP-Aktion", 0, id);
    mcpConsoleOps.set(id, { since: 0, done: false });
  }
  const state = mcpConsoleOps.get(id);
  if (!state) return;
  for (const ev of snap.events || []) {
    const seq = Number(ev.seq) || 0;
    if (seq <= state.since) continue;
    state.since = seq;
    logServerEvent(id, ev);
  }
  if (snap.done) {
    state.done = true;
    const ok = snap.ok === true;
    finishConsoleOp(id, ok ? "ok" : "error", snap.message || (ok ? "Fertig." : "Fehler."));
  }
}

async function pollMcpConsoleOps() {
  try {
    const res = await fetch(`/api/progress/ops?origin=${MCP_CONSOLE_ORIGIN}`);
    if (!res.ok) return;
    const data = await res.json();
    for (const snap of data.ops || []) applyMcpConsoleOp(snap);
  } catch {
    // The console view of MCP actions is optional. MCP keeps working without it.
  }
}

// ---------- devices ----------

function renderDevices() {
  const box = $("devices");
  box.textContent = "";
  if (state.devices.length === 0) {
    box.append(el("p", "empty", "Keine Geräte gefunden. Verbinde ein Gerät und aktiviere USB-Debugging."));
    return;
  }

  for (const d of state.devices) {
    const card = el("label", "device-card");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = state.selected.has(d.serial);
    cb.addEventListener("change", () => {
      if (cb.checked) state.selected.add(d.serial);
      else state.selected.delete(d.serial);
      updateSelection();
    });

    const body = el("div", "device-body");
    const title = el("div", "device-title");
    title.append(el("strong", "", d.model || d.serial));
    const booting = d.booting === true && typeof d.bootPercent === "number";
    const good = d.state === "device" && !d.error;
    title.append(
      el("span", "badge " + (booting ? "warn" : good ? "good" : "bad"), booting ? "startet" : STATE_LABELS[d.state] || d.state),
    );

    const details = el("div", "device-details");
    const kv = (k, v) => {
      const s = el("span", "kv-inline");
      s.append(el("span", "k", k), el("span", "v", v));
      details.append(s);
    };
    kv("Serie", d.serial);
    if (d.android) kv("Android", d.android);
    if (typeof d.batteryLevel === "number") kv("Akku", `${d.batteryLevel} %`);

    body.append(title, details);
    if (booting) {
      const percent = clampPercent(d.bootPercent);
      const box = el("div", "device-boot");
      box.setAttribute("role", "progressbar");
      box.setAttribute("aria-label", `${d.model || d.serial}: Emulator startet`);
      box.setAttribute("aria-valuemin", "0");
      box.setAttribute("aria-valuemax", "100");
      box.setAttribute("aria-valuenow", String(percent));
      const head = el("div", "device-boot-head");
      head.append(el("span", "device-boot-title", "Emulator startet …"), el("span", "device-boot-percent", `${percent} %`));
      const track = el("div", "device-boot-track");
      const bar = el("div", "device-boot-bar");
      bar.style.width = `${percent}%`;
      track.append(bar);
      box.append(head, track);
      body.append(box);
    }
    if (d.error) body.append(el("div", "device-error", d.error));

    card.append(cb, body);
    box.append(card);
  }
}

function updateSelection() {
  const text = `${state.selected.size} ausgewählt`;
  $("selected-count").textContent = text;
  const global = $("global-selection");
  if (global) {
    global.textContent = `${text} · ${state.devices.length} Gerät(e)`;
    global.classList.toggle("some", state.selected.size > 0);
  }
  const total = state.devices.length;
  const all = $("select-all");
  all.checked = total > 0 && state.selected.size === total;
  all.indeterminate = state.selected.size > 0 && state.selected.size < total;
}

function selectedSerials() {
  return state.devices.filter((d) => state.selected.has(d.serial)).map((d) => d.serial);
}

function requireSelection(box) {
  const serials = selectedSerials();
  if (serials.length === 0) {
    showMessage(box, "Bitte zuerst mindestens ein Gerät auswählen.");
    return null;
  }
  return serials;
}

let refreshInFlight = false;
let lastDeviceSignature = "";

async function refresh(options = {}) {
  const quiet = options.quiet === true;
  const track = options.track === true;
  if (refreshInFlight) {
    if (track) consoleInfo("Die Geräte werden schon aktualisiert.");
    return;
  }
  refreshInFlight = true;
  if (!quiet) $("status").textContent = "Lade Geräte …";
  const opId = track ? newOpId() : null;
  if (opId) consoleStart("Geräte aktualisieren", 0, opId);
  try {
    const data = opId
      ? await trackedJson(opId, "/api/devices")
      : await api("/api/devices");
    const signature = JSON.stringify(data.devices) + "|" + data.adb + "|" + data.packagesFileExists;

    // Keep the selection and change the page only when something is different.
    const known = new Set(data.devices.map((d) => d.serial));
    for (const s of [...state.selected]) {
      if (!known.has(s)) state.selected.delete(s);
    }
    if (signature !== lastDeviceSignature) {
      lastDeviceSignature = signature;
      state.devices = data.devices;
      renderDevices();
      updateSelection();
    }

    state.scrcpyRunning = Array.isArray(data.scrcpy) ? data.scrcpy : [];
    renderScrcpyRunning();

    const parts = [`${data.devices.length} Gerät(e)`, `adb: ${data.adb}`];
    if (!data.packagesFileExists) parts.push("packages.txt nicht gefunden");
    parts.push(`Automatik alle ${AUTO_REFRESH_MS / 1000} s`);
    $("status").textContent = parts.join(" · ");
    if (opId) consoleOpFinish(opId, true, `Geräte aktualisiert: ${data.devices.length} Gerät(e).`);
  } catch (err) {
    $("status").textContent = err.message;
    if (opId) consoleOpAbort(opId, "Geräte aktualisieren", err.message);
  } finally {
    refreshInFlight = false;
  }
}

// ---------- emulators ----------

function renderEmulators() {
  const info = state.emulators;
  const sdk = info.sdk;
  const status = $("emu-status");
  if (!sdk) {
    status.textContent = "";
  } else if (!sdk.exists) {
    status.textContent = `SDK nicht gefunden: ${sdk.root}`;
  } else {
    status.textContent = `SDK: ${sdk.root}${sdk.tools ? "" : " · Werkzeuge fehlen"}`;
  }

  const needTools = !!(sdk && sdk.exists && !sdk.tools);
  $("emu-tools-note").hidden = !needTools;
  $("emu-tools-row").hidden = !needTools;
  if (needTools) {
    $("emu-tools-note").textContent =
      "Für neue Emulatoren und weitere Android-Versionen fehlen die SDK-Werkzeuge (sdkmanager, avdmanager). Sie lassen sich hier einmalig laden (ca. 156 MB).";
  }

  const list = $("emu-list");
  list.textContent = "";
  if (info.avds.length === 0) list.append(el("p", "empty", "Noch keine Emulatoren vorhanden."));
  for (const a of info.avds) {
    const row = el("div", "profile-row");
    const inf = el("div", "profile-info");
    inf.append(el("strong", "", a.name), el("span", "muted", a.label || a.target || ""));
    inf.append(el("span", "muted emu-progress", `${a.cores} Kerne · ${a.ramGB} GB RAM · ${a.storageGB} GB Speicher`));
    if (a.path) inf.append(el("span", "muted emu-progress", `Ort: ${a.path}`));
    if (a.starting) {
      const parts = [a.adbState ? `adb: ${a.adbState}` : "noch nicht in adb"];
      if (a.startedAt) parts.push(`seit ${Math.max(1, Math.round((Date.now() - a.startedAt) / 1000))} s`);
      inf.append(el("span", "muted emu-progress", parts.join(" · ")));
    }
    row.append(inf);
    const badge = a.running
      ? el("span", "badge good", `läuft · ${a.serial}`)
      : a.starting
        ? el("span", "badge warn", "startet noch")
        : el("span", "badge off", "aus");
    row.append(badge);
    const actions = el("div", "profile-actions");
    const add = (label, fn, disabled) => {
      const b = el("button", "", label);
      b.type = "button";
      b.disabled = !!disabled;
      b.addEventListener("click", fn);
      actions.append(b);
    };
    add("Starten", () => emulatorAction("start", a.name, `Starte Emulator „${a.name}“ …`), a.running || a.starting || !sdk || !sdk.emulator);
    add("Stoppen", () => emulatorAction("stop", a.name, `Stoppe Emulator „${a.name}“ …`), !a.running);
    add("Löschen", () => emulatorAction("delete", a.name, `Lösche Emulator „${a.name}“ …`), a.running || a.starting);
    row.append(actions);

    const locked = a.running || a.starting;
    const specBox = el("div", "emu-settings");
    const field = (labelText, value, min, max) => {
      const wrap = el("label", "emu-field");
      const input = el("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      input.value = String(value);
      input.disabled = locked;
      wrap.append(el("span", "", labelText), input);
      return input;
    };
    const coresInput = field("Kerne", a.cores, 1, 16);
    const ramInput = field("RAM (GB)", a.ramGB, 1, 64);
    const storageInput = field("Speicher (GB)", a.storageGB, 6, 256);
    const saveSpec = el("button", "", "Speichern");
    saveSpec.type = "button";
    saveSpec.disabled = locked;
    saveSpec.title = locked ? "Stoppe den Emulator zuerst." : "";
    saveSpec.addEventListener("click", () =>
      saveEmulatorSpec(a.name, Number(coresInput.value), Number(ramInput.value), Number(storageInput.value)),
    );
    specBox.append(coresInput.parentElement, ramInput.parentElement, storageInput.parentElement, saveSpec);
    if (locked) specBox.append(el("span", "muted emu-locked", "Zum Ändern stoppen"));
    row.append(specBox);
    list.append(row);
  }

  const select = $("emu-image");
  const current = select.value;
  select.textContent = "";
  if (info.images.length === 0) {
    const o = el("option", "", "Kein Systemabbild verfügbar");
    o.value = "";
    select.append(o);
  }
  for (const im of info.images) {
    const o = el("option", "", `${im.label} – ${im.installed ? "installiert" : "Download nötig"}`);
    o.value = im.package;
    select.append(o);
  }
  if (current && info.images.some((im) => im.package === current)) select.value = current;

  const drives = Array.isArray(info.drives) ? info.drives : [];
  const driveSelect = $("emu-drive");
  const currentDrive = driveSelect.value;
  driveSelect.textContent = "";
  const minFree = typeof info.minFreeGB === "number" ? info.minFreeGB : 9;
  for (const d of drives) {
    const free = typeof d.freeGB === "number" ? d.freeGB : null;
    const freeText = free === null ? "Speicher unbekannt" : `${free.toFixed(1)} GB frei`;
    const enough = free === null || free >= minFree;
    const o = el("option", "", `${d.label} – ${freeText}${enough ? "" : " (zu wenig)"}`);
    o.value = d.root;
    driveSelect.append(o);
  }
  if (drives.length > 0) {
    if (currentDrive && drives.some((d) => d.root === currentDrive)) driveSelect.value = currentDrive;
    else {
      const best = drives.find((d) => typeof d.freeGB !== "number" || d.freeGB >= minFree) ?? drives[0];
      driveSelect.value = best.root;
    }
  }

  $("emu-image-note").textContent = info.imagesNote || "";
  $("btn-emu-create").disabled = !(sdk && sdk.exists && sdk.tools && info.images.length > 0 && drives.length > 0);
  $("btn-emu-tools").disabled = info.toolsLoading || !(sdk && sdk.exists);

  const stopped = info.avds.filter((a) => !a.running && !a.starting);
  const loadSelect = $("emu-loadtest-target");
  const previousLoadTarget = loadSelect.value;
  loadSelect.textContent = "";
  if (stopped.length === 0) {
    const o = el("option", "", "Kein gestoppter Emulator");
    o.value = "";
    loadSelect.append(o);
  }
  for (const a of stopped) {
    const o = el("option", "", `${a.name} – ${a.cores} Kerne, ${a.ramGB} GB RAM, ${a.storageGB} GB Speicher`);
    o.value = a.name;
    loadSelect.append(o);
  }
  if (previousLoadTarget && stopped.some((a) => a.name === previousLoadTarget)) loadSelect.value = previousLoadTarget;
  $("btn-emu-loadtest").disabled = stopped.length === 0 || !(sdk && sdk.exists && sdk.emulator);
}

async function loadEmulators() {
  try {
    state.emulators = await api("/api/emulators");
    renderEmulators();
  } catch (err) {
    $("emu-status").textContent = err.message;
  }
}

async function emulatorAction(kind, name, busy) {
  const box = $("results-emu");
  const verb = kind === "start" ? "Starten" : kind === "stop" ? "Stoppen" : "Löschen";
  const label = `Emulator ${verb}: ${name}`;
  await withBusy(box, busy, async () => {
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedJson(opId, `/api/emulators/${kind}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    showMessage(box, data.message || "Fertig.", "ok");
    consoleOpFinish(opId, true, data.message || `${label}: fertig.`);
    await loadEmulators();
    refresh({ quiet: true });
    // A fresh emulator needs a while to boot. Check the list again until it shows up in adb.
    if (kind === "start" && state.emulators.avds.some((a) => a.name === name && a.starting)) {
      let tries = 0;
      let sawStarting = true;
      const tick = async () => {
        await loadEmulators();
        const a = state.emulators.avds.find((x) => x.name === name);
        if (a && a.starting) {
          sawStarting = true;
          if (++tries < 36) setTimeout(tick, 5000);
        } else if (a && a.running && sawStarting) {
          consoleInfo(`Emulator „${name}“ läuft jetzt (${a.serial}).`);
          refresh({ quiet: true });
        }
      };
      setTimeout(tick, 4000);
    }
  });
}

function readEmuSpecInputs() {
  return { cores: Number($("emu-cores").value), ramGB: Number($("emu-ram").value), storageGB: Number($("emu-storage").value) };
}

async function saveEmulatorSpec(name, cores, ramGB, storageGB) {
  const box = $("results-emu");
  const label = `Emulator ändern: ${name}`;
  await withBusy(box, `Speichere Einstellungen für „${name}“ …`, async () => {
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedJson(opId, "/api/emulators/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, cores, ramGB, storageGB }),
      });
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    showMessage(box, data.message || "Gespeichert.", "ok");
    consoleOpFinish(opId, true, data.message || `${label}: gespeichert.`);
    await loadEmulators();
  });
}

function renderBenchmark(r) {
  const box = $("emu-benchmark");
  box.hidden = false;
  box.classList.remove("bad");
  box.textContent = "";
  const headline =
    r.maxEmulators === 0
      ? "Mit diesen Werten passt kein Emulator gleichzeitig auf diesen Computer."
      : `Empfehlung: etwa ${r.maxEmulators} Emulator(en) gleichzeitig.`;
  box.append(el("strong", "benchmark-title", headline));
  box.append(
    el(
      "p",
      "benchmark-detail",
      `Computer: ${r.host.cores} Kerne, ${r.host.totalRamGB} GB RAM (${r.host.freeRamGB} GB frei). Pro Emulator: ${r.spec.cores} Kerne, ${r.spec.ramGB} GB RAM, ${r.spec.storageGB} GB Speicher.`,
    ),
  );
  const list = el("ul", "benchmark-list");
  const item = (text) => list.append(el("li", "", text));
  item(`Prozessor: ${r.usableCores} nutzbare Kerne (${r.reservedCores} für das System reserviert) / ${r.spec.cores} pro Emulator → ${r.byCpu}`);
  item(`Arbeitsspeicher: ${r.usableRamGB} GB nutzbar (${r.reservedRamGB} GB für das System reserviert) / ${r.spec.ramGB} GB pro Emulator → ${r.byRam}`);
  if (r.byDisk === null || r.diskFreeGB === null) item("Speicherplatz: nicht ermittelt");
  else {
    item(
      `Speicherplatz auf Laufwerk ${r.drive || "?"} – ${r.diskFreeGB} GB frei / ca. ${r.diskPerEmulatorGB} GB pro Emulator → ${r.byDisk}`,
    );
  }
  const limitLabels = { cpu: "Prozessor", ram: "Arbeitsspeicher", storage: "Speicherplatz", balanced: "mehrere Grenzen gleichzeitig" };
  item(`Grenze: ${limitLabels[r.bottleneck] || r.bottleneck}.`);
  item(`Aktuell eingerichtet: ${r.configured} Emulator(en), davon ${r.running} aktiv oder startend.`);
  box.append(list);
  if (r.configuredPlan) renderConfiguredPlan(r.configuredPlan);
  renderLoadTestHistory(r.loadTests);
  if (r.running > r.maxEmulators) {
    box.append(
      el(
        "p",
        "benchmark-warn",
        `Hinweis: Es sind schon ${r.running} Emulatoren aktiv oder startend. Mit diesen Einstellungen können weniger gleichzeitig flüssig laufen.`,
      ),
    );
  }
}

function renderConfiguredPlan(plan) {
  const box = $("emu-benchmark");
  const wrap = el("div", "benchmark-plan");
  const title =
    plan.selected.length > 0
      ? `Eingerichtete Emulatoren gemeinsam: ${plan.selected.length} von ${plan.items.length} empfohlen`
      : `Eingerichtete Emulatoren gemeinsam: keiner von ${plan.items.length} passt`;
  wrap.append(el("strong", "benchmark-plan-title", title));
  if (plan.selected.length > 0) {
    wrap.append(
      el(
        "p",
        "benchmark-detail",
        `Empfohlene Gruppe: ${plan.selected.join(", ")}. Zusammen: ${plan.totalCores} Kerne, ${plan.totalRamGB} GB RAM, ${plan.totalStorageGB} GB Datenpartition.`,
      ),
    );
  } else {
    wrap.append(el("p", "benchmark-detail", "Keiner der eingerichteten Emulatoren passt mit den aktuellen Werten und dem freien Speicherplatz auf den PC."));
  }
  const list = el("div", "plan-list");
  for (const item of plan.items) {
    const row = el("div", "plan-item" + (item.selected ? " selected" : ""));
    const badge = item.selected
      ? el("span", "badge good", "in Gruppe")
      : item.running || item.starting
        ? el("span", "badge warn", "läuft, nicht in Gruppe")
        : el("span", "badge off", "passt nicht");
    row.append(badge, el("strong", "", item.name));
    row.append(
      el(
        "span",
        "plan-spec",
        `${item.cores} Kerne · ${item.ramGB} GB RAM · ${item.storageGB} GB Speicher${item.drive ? ` · ${item.drive}` : ""}`,
      ),
    );
    if (item.reason) row.append(el("div", "plan-reason", item.reason));
    list.append(row);
  }
  wrap.append(list);
  const runningOutside = plan.items.filter((item) => (item.running || item.starting) && !item.selected).map((item) => item.name);
  if (runningOutside.length > 0) {
    const names = runningOutside.join(", ");
    wrap.append(
      el(
        "p",
        "benchmark-warn",
        runningOutside.length === 1
          ? `Achtung: ${names} läuft bereits, ist aber nicht in der empfohlenen Gruppe.`
          : `Achtung: ${names} laufen bereits, sind aber nicht in der empfohlenen Gruppe.`,
      ),
    );
  }
  wrap.append(el("p", "benchmark-detail", "Die Übersicht rechnet nur. Sie startet und stoppt keine Emulatoren."));
  box.append(wrap);
}

function formatLoadTestNumber(value, digits) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "?";
  return number.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatLoadTestTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso || "?");
  return date.toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function renderLoadTestHistory(loadTests) {
  const box = $("emu-benchmark");
  const entries = Array.isArray(loadTests) ? loadTests : [];
  const wrap = el("div", "benchmark-history");
  wrap.append(el("strong", "benchmark-plan-title", `Gespeicherte Lasttests: ${entries.length}`));
  if (entries.length === 0) {
    wrap.append(el("p", "benchmark-detail", "Noch keine gespeicherten Lasttests. Starte unten einen kurzen Lasttest; das Ergebnis erscheint dann hier."));
    box.append(wrap);
    return;
  }
  wrap.append(
    el("p", "benchmark-detail", "Neueste zuerst. Die Werte gelten für den ganzen PC. Vergleiche Tests mit ähnlicher Grundlast."),
  );
  const scroll = el("div", "loadtest-history-wrap");
  const table = el("table", "loadtest-history");
  const thead = el("thead");
  const headRow = el("tr");
  for (const title of ["Zeitpunkt", "Emulator", "Einstellungen", "Boot", "CPU-Mehrlast", "RAM"]) {
    headRow.append(el("th", "", title));
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = el("tbody");
  for (const entry of entries) {
    const row = el("tr");
    row.append(el("td", "", formatLoadTestTime(entry.finishedAt)));
    const nameCell = el("td");
    nameCell.append(el("strong", "", entry.name || "?"));
    row.append(nameCell);
    const spec = entry.spec || {};
    row.append(
      el(
        "td",
        "",
        `${spec.cores ?? "?"} Kerne · ${spec.ramGB ?? "?"} GB RAM · ${spec.storageGB ?? "?"} GB Speicher`,
      ),
    );
    row.append(el("td", "", `${formatLoadTestNumber((Number(entry.bootMs) || 0) / 1000, 1)} s`));
    const cpuCell = el("td");
    cpuCell.append(el("span", "loadtest-metric", `+${formatLoadTestNumber(entry.cpuImpactPercent, 1)} %`));
    cpuCell.append(
      el(
        "span",
        "loadtest-sub",
        `Basis ${formatLoadTestNumber(entry.baselineCpuPercent, 1)} %, Last ${formatLoadTestNumber(entry.loadCpuPercent, 1)} %`,
      ),
    );
    row.append(cpuCell);
    const ramCell = el("td");
    ramCell.append(el("span", "loadtest-metric", `${formatLoadTestNumber(entry.ramUsedGB, 2)} GB`));
    ramCell.append(el("span", "loadtest-sub", `${formatLoadTestNumber(entry.loadFreeRamGB, 2)} GB frei`));
    row.append(ramCell);
    tbody.append(row);
  }
  table.append(tbody);
  scroll.append(table);
  wrap.append(scroll);
  box.append(wrap);
}

async function runBenchmark() {
  const box = $("emu-benchmark");
  const btn = $("btn-emu-benchmark");
  btn.disabled = true;
  box.hidden = false;
  box.classList.remove("bad");
  box.textContent = "Berechne Benchmark …";
  try {
    const data = await api("/api/emulators/benchmark", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...readEmuSpecInputs(), drive: $("emu-drive").value }),
    });
    renderBenchmark(data);
  } catch (err) {
    box.classList.add("bad");
    box.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function renderLoadTest(r) {
  const box = $("emu-loadtest-result");
  box.hidden = false;
  box.classList.remove("bad");
  box.textContent = "";
  const spec = r.spec || {};
  box.append(el("strong", "benchmark-title", `Lasttest „${r.name}“: fertig`));
  box.append(
    el(
      "p",
      "benchmark-detail",
      `Boot in ${((Number(r.bootMs) || 0) / 1000).toFixed(1)} s, Messung über ${((Number(r.measureMs) || 0) / 1000).toFixed(1)} s.`,
    ),
  );
  const list = el("ul", "benchmark-list");
  const item = (text) => list.append(el("li", "", text));
  item(`CPU am PC: ${r.loadCpuPercent} % während des Tests, vorher ${r.baselineCpuPercent} % → Mehrlast etwa ${r.cpuImpactPercent} %.`);
  item(`RAM am PC: ${r.loadFreeRamGB} GB frei während des Tests, vorher ${r.baselineFreeRamGB} GB → belegt etwa ${r.ramUsedGB} GB.`);
  item(`Einstellungen: ${spec.cores} Kerne, ${spec.ramGB} GB RAM, ${spec.storageGB} GB Speicher.`);
  item(r.stopped ? "Emulator danach wieder gestoppt." : `Warnung: ${r.stopMessage || "Emulator konnte nicht gestoppt werden."}`);
  box.append(list);
  box.append(el("p", "benchmark-detail", "CPU und RAM gelten für den ganzen PC. Andere Programme und laufende Emulatoren beeinflussen die Werte."));
}

async function runLoadTest() {
  const box = $("emu-loadtest-result");
  const btn = $("btn-emu-loadtest");
  const select = $("emu-loadtest-target");
  const name = select.value;
  if (!name) return;
  const label = `Lasttest: ${name}`;
  btn.disabled = true;
  select.disabled = true;
  box.hidden = false;
  box.classList.remove("bad");
  box.textContent = `Lasttest für „${name}“ läuft … Der Emulator wird gestartet, gemessen und danach gestoppt. Fortschritt im Konsolenprotokoll.`;
  const opId = newOpId();
  consoleStart(label, 0, opId);
  let saved = false;
  try {
    const data = await trackedJson(opId, "/api/emulators/loadtest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    saved = data.stopped === true && Boolean(data.finishedAt);
    renderLoadTest(data);
    consoleOpFinish(opId, true, data.message || "Lasttest fertig.");
  } catch (err) {
    consoleOpAbort(opId, label, err.message);
    box.classList.add("bad");
    box.textContent = err.message;
  } finally {
    select.disabled = false;
    btn.disabled = false;
    await loadEmulators();
    refresh({ quiet: true });
    if (saved && !$("emu-benchmark").hidden) await runBenchmark();
  }
}

async function createEmulator() {
  const box = $("results-emu");
  const name = $("emu-name").value.trim();
  const pkg = $("emu-image").value;
  const drive = $("emu-drive").value;
  const spec = readEmuSpecInputs();
  if (!name) {
    showMessage(box, "Bitte einen Namen für den Emulator eingeben.");
    return;
  }
  const image = state.emulators.images.find((im) => im.package === pkg);
  if (!image) {
    showMessage(box, "Bitte ein Systemabbild auswählen.");
    return;
  }
  await withBusy(box, "Prüfe Eingaben …", async () => {
    if (!image.installed) {
      showMessage(box, `Lade Systemabbild ${image.label} … Das dauert je nach Verbindung mehrere Minuten.`, "muted");
      const installLabel = `Systemabbild laden: ${image.label}`;
      const installOp = newOpId();
      consoleStart(installLabel, 0, installOp);
      try {
        await trackedJson(installOp, "/api/emulators/install-image", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ package: pkg }),
        });
      } catch (err) {
        consoleOpAbort(installOp, installLabel, err.message);
        throw err;
      }
      consoleOpFinish(installOp, true, `Systemabbild geladen: ${image.label}`);
      await loadEmulators();
    }
    showMessage(box, `Erstelle Emulator „${name}“ …`, "muted");
    const label = `Emulator erstellen: ${name}`;
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedJson(opId, "/api/emulators/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, package: pkg, drive, ...spec }),
      });
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    showMessage(box, data.message, "ok");
    consoleOpFinish(opId, true, data.message || `Emulator „${name}“ erstellt.`);
    $("emu-name").value = "";
    await loadEmulators();
  });
}

$("btn-emu-reload").addEventListener("click", () => loadEmulators());
$("btn-emu-create").addEventListener("click", createEmulator);
$("btn-emu-benchmark").addEventListener("click", runBenchmark);
$("btn-emu-loadtest").addEventListener("click", runLoadTest);
$("emu-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") createEmulator();
});
$("btn-emu-tools").addEventListener("click", async () => {
  // One load at a time. The button stays locked until the server answers.
  if (state.emulators.toolsLoading) return;
  const box = $("results-emu");
  const btn = $("btn-emu-tools");
  const label = btn.textContent;
  state.emulators.toolsLoading = true;
  btn.disabled = true;
  btn.textContent = "Lade SDK-Werkzeuge …";
  try {
    await withBusy(box, "Lade SDK-Werkzeuge (ca. 156 MB) … Das dauert ein bis drei Minuten.", async () => {
      const label = "SDK-Werkzeuge laden";
      const opId = newOpId();
      consoleStart(label, 0, opId);
      let data;
      try {
        data = await trackedJson(opId, "/api/emulators/tools", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
      } catch (err) {
        consoleOpAbort(opId, label, err.message);
        throw err;
      }
      showMessage(box, data.message, "ok");
      consoleOpFinish(opId, true, data.message || "SDK-Werkzeuge geladen.");
      await loadEmulators();
    });
  } finally {
    state.emulators.toolsLoading = false;
    btn.textContent = label;
    btn.disabled = !(state.emulators.sdk && state.emulators.sdk.exists);
  }
});

// ---------- wireless QR pairing ----------

const PAIR_POLL_MS = 1000;
const PAIR_ACTIVE = ["waiting", "pairing", "paired", "connecting"];
const PAIR_PERCENT = { waiting: 10, pairing: 40, paired: 65, connecting: 85, connected: 100, error: 100, timeout: 100, cancelled: 100 };
let pairTimer = null;
let pairConsoleId = null;
let pairConsoleOp = null;
let pairConsoleState = "";

function stopPairPolling() {
  if (pairTimer) {
    clearInterval(pairTimer);
    pairTimer = null;
  }
}

function showPairStatus(text, kind) {
  const status = $("pair-status");
  status.textContent = text;
  status.className = "msg " + kind;
}

function renderPair(session, svg) {
  const box = $("pair-box");
  const qr = $("pair-qr");
  if (!session) {
    box.hidden = true;
    qr.textContent = "";
    stopPairPolling();
    return;
  }
  const active = PAIR_ACTIVE.includes(session.state);
  box.hidden = false;
  if (svg) qr.innerHTML = svg;
  else if (!active) qr.textContent = "";
  const kind = active ? "muted" : session.state === "connected" ? "ok" : session.state === "cancelled" ? "muted" : "err";
  showPairStatus(session.message, kind);
  if (session.id !== pairConsoleId) {
    pairConsoleId = session.id;
    pairConsoleState = "";
    pairConsoleOp = `pair-${session.id}`;
    consoleStart("Wireless-ADB QR-Kopplung", 0, pairConsoleOp);
  }
  if (session.state !== pairConsoleState) {
    pairConsoleState = session.state;
    const percent = PAIR_PERCENT[session.state] ?? 0;
    if (session.state === "connected") consoleOpFinish(pairConsoleOp, true, session.message);
    else if (session.state === "error" || session.state === "timeout") consoleOpFinish(pairConsoleOp, false, session.message);
    else if (session.state === "cancelled") {
      consoleOpUpdate(pairConsoleOp, 100, session.message, "info");
      consoleOpCancel(pairConsoleOp, "QR-Kopplung abgebrochen.");
    } else {
      consoleOpUpdate(pairConsoleOp, percent, session.message, session.state === "waiting" ? "info" : "step");
    }
  }
  if (active) {
    if (!pairTimer) pairTimer = setInterval(pollPair, PAIR_POLL_MS);
  } else {
    stopPairPolling();
    if (session.state === "connected") refresh({ quiet: true });
  }
}

async function pollPair() {
  try {
    const data = await api("/api/pair/status");
    renderPair(data.session, data.svg);
  } catch (err) {
    stopPairPolling();
    $("pair-box").hidden = false;
    showPairStatus(err.message, "err");
  }
}

$("btn-pair-qr").addEventListener("click", async () => {
  try {
    const data = await api("/api/pair/start", { method: "POST" });
    renderPair(data.session, data.svg);
  } catch (err) {
    $("pair-box").hidden = false;
    showPairStatus(err.message, "err");
  }
});

$("btn-pair-cancel").addEventListener("click", async () => {
  try {
    const data = await api("/api/pair/cancel", { method: "POST" });
    renderPair(data.session, data.svg);
  } catch (err) {
    $("pair-box").hidden = false;
    showPairStatus(err.message, "err");
  }
});

function renderScrcpyRunning() {
  const note = $("scrcpy-running-note");
  if (state.scrcpyRunning.length === 0) {
    note.textContent = "Gerade gespiegelt: keine Geräte.";
    return;
  }
  const list = state.scrcpyRunning.map((r) => `${r.serial} (PID ${r.pid})`).join(", ");
  note.textContent = `Gerade gespiegelt (${state.scrcpyRunning.length}): ${list}`;
}

// ---------- results ----------

function renderResults(box, results, opts = {}) {
  box.textContent = "";
  for (const r of results) {
    const block = el("div", "result " + (r.ok ? "ok" : "fail"));

    const head = el("div", "result-head");
    head.append(el("span", "result-serial", r.serial));
    const badgeText = r.ok ? "OK" : r.timedOut ? "Zeitüberschreitung" : "Fehler";
    head.append(el("span", "badge " + (r.ok ? "good" : "bad"), badgeText));
    if (typeof r.durationMs === "number") head.append(el("span", "muted", `${r.durationMs} ms`));
    block.append(head);
    if (r.hint) block.append(el("div", "result-hint", r.hint));

    const out = (r.stdout || "").trimEnd();
    const err = (r.stderr || "").trimEnd();
    const savedPath = r.data && r.data.savedPath;

    if (opts.screenshot && r.dataUrl) {
      const img = el("img", "shot");
      img.src = r.dataUrl;
      img.alt = `Screenshot ${r.serial}`;
      block.append(img);
    }
    if (savedPath) block.append(el("div", "saved", `Gespeichert: ${savedPath}`));
    if (out) block.append(el("pre", "", out));
    if (err) block.append(el("pre", r.ok ? "" : "err", err));
    if (!out && !err && !r.dataUrl && !savedPath) {
      block.append(el("p", "muted", r.ok ? "Fertig (keine Ausgabe)." : "Fehler ohne Ausgabe."));
    }
    box.append(block);
  }

  const failed = results.filter((r) => !r.ok).map((r) => r.serial);
  if (opts.retry && failed.length > 0) {
    const bar = el("div", "retry-row");
    const btn = el("button", "", `Nur Fehler erneut versuchen (${failed.length})`);
    btn.type = "button";
    btn.addEventListener("click", () => opts.retry(failed));
    bar.append(btn);
    box.append(bar);
  }
}

async function withBusy(box, label, fn) {
  showMessage(box, label, "muted");
  try {
    await fn();
  } catch (err) {
    showMessage(box, err.message);
  }
}

// ---------- result log for the export ----------

function recordResults(label, results) {
  const clean = results.map((r) => ({
    serial: r.serial,
    ok: r.ok === true,
    exitCode: typeof r.exitCode === "number" ? r.exitCode : null,
    durationMs: typeof r.durationMs === "number" ? r.durationMs : 0,
    timedOut: r.timedOut === true,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  }));
  if (clean.length === 0) return;
  state.resultLog.push({ action: label, at: new Date().toISOString(), results: clean });
  if (state.resultLog.length > 100) state.resultLog.shift();
  updateExportCount();
}

function updateExportCount() {
  const runs = state.resultLog.length;
  const rows = state.resultLog.reduce((n, entry) => n + entry.results.length, 0);
  $("export-count").textContent = runs === 0 ? "Noch keine Ergebnisse" : `${runs} Aktion(en), ${rows} Geräteergebnis(se)`;
}

/** Put new results in place of the old results for the same device. */
function mergeResults(previous, again) {
  const bySerial = new Map(again.map((r) => [r.serial, r]));
  return previous.map((r) => bySerial.get(r.serial) ?? r);
}

async function executeAction(action, serials, params, opId) {
  const options = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, serials, params }),
  };
  const data = opId ? await trackedJson(opId, "/api/action", options) : await api("/api/action", options);
  return data.results || [];
}

/**
 * Run a task for some devices, show the results and offer a retry button for failed devices.
 * `call(targets, opId)` returns the result list and reports progress for `opId`.
 * `busy` and `busyRetry` are the two waiting texts.
 */
async function runTask(box, opts, targets, call, busy, busyRetry) {
  const label = opts.label || "Aktion";
  const run = async (current, previous, isRetry) => {
    await withBusy(box, isRetry ? busyRetry : busy, async () => {
      const opId = newOpId();
      const title = isRetry
        ? `${label} (nur Fehler: ${current.length} Gerät(e))`
        : `${label}${current.length ? ` · ${current.length} Gerät(e)` : ""}`;
      consoleStart(title, 0, opId);
      let results;
      try {
        results = await call(current, opId);
      } catch (err) {
        consoleOpAbort(opId, label, err.message);
        throw err;
      }
      recordResults(isRetry ? `${label} (nur Fehler)` : label, results);
      const merged = previous ? mergeResults(previous, results) : results;
      renderResults(box, merged, { ...opts, retry: (failed) => run(failed, merged, true) });
      const okCount = results.filter((r) => r.ok).length;
      const failed = results.length - okCount;
      consoleOpFinish(opId, failed === 0, `${label}: ${okCount}/${results.length} OK${failed ? `, ${failed} Fehler` : ""}`);
    });
  };
  await run(targets, null, false);
}

async function runAction(box, action, params, opts = {}) {
  const serials = requireSelection(box);
  if (!serials) return;
  await runTask(
    box,
    { ...opts, label: opts.label || action },
    serials,
    (targets, opId) => executeAction(action, targets, params, opId),
    "Läuft …",
    "Wiederhole Fehler …",
  );
}

async function runAddressAction(box, action, params, label) {
  // Connect and disconnect use an address instead of the device selection, so there is no target list.
  await runTask(
    box,
    { label: label || action },
    [],
    (targets, opId) => executeAction(action, [], params, opId),
    "Läuft …",
    "Wiederhole Fehler …",
  );
}

async function upload(buildUrl, serials, file, box, label) {
  const size = file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(file.size / 1024)} KB`;
  await runTask(
    box,
    { label: label || file.name },
    serials,
    async (targets, opId) => {
      const data = await trackedUpload(opId, buildUrl(targets), file, `Sende ${file.name}`);
      return data.results || [];
    },
    `Übertrage ${file.name} (${size}) …`,
    `Wiederhole Fehler für ${file.name} …`,
  );
}

// ---------- packages ----------

async function loadPackages(quiet = false) {
  const box = $("package-results");
  const serials = selectedSerials();
  if (serials.length === 0) {
    showMessage(box, "Bitte zuerst mindestens ein Gerät auswählen.");
    return;
  }
  const serial = state.packagesSerial && serials.includes(state.packagesSerial) ? state.packagesSerial : serials[0];
  state.packagesSerial = serial;
  $("packages-note").textContent =
    `Status von ${serial}.` + (serials.length > 1 ? ` Aktionen gelten für ${serials.length} Geräte.` : "");
  if (!quiet) {
    box.textContent = "";
    $("package-list").textContent = "";
    box.append(el("p", "msg muted", "Lade Pakete …"));
  }
  const label = `Pakete laden: ${serial}`;
  const opId = quiet ? null : newOpId();
  if (opId) consoleStart(label, 0, opId);
  try {
    const url = `/api/packages?serial=${encodeURIComponent(serial)}`;
    const data = opId ? await trackedJson(opId, url) : await api(url);
    state.packages = data.known;
    $("packages-file-note").textContent = data.packagesFileExists
      ? `${data.custom ? "Eigene Liste" : "SamFw-Liste"}: ${data.knownTotal} Pakete aus ${data.packagesFile} · ${data.installedCount} Pakete auf dem Gerät installiert`
      : `Datei ${data.packagesFile} nicht gefunden · ${data.installedCount} Pakete auf dem Gerät installiert`;
    if (!quiet) box.textContent = "";
    renderPackages();
    if (opId) consoleOpFinish(opId, true, `Pakete geladen: ${data.knownTotal} in der Liste, ${data.installedCount} auf ${serial}.`);
  } catch (err) {
    if (opId) {
      consoleOpAbort(opId, label, err.message);
      showMessage(box, err.message);
    } else if (!quiet) {
      showMessage(box, err.message);
    }
  }
}

function renderPackages() {
  const list = $("package-list");
  list.textContent = "";
  const q = $("package-search").value.trim().toLowerCase();
  const rows = state.packages.filter((p) => !q || p.name.toLowerCase().includes(q));
  if (rows.length === 0) {
    list.append(el("p", "empty", state.packages.length === 0 ? "Keine Pakete in der Liste." : "Kein Paket passt zur Suche."));
    return;
  }

  for (const p of rows) {
    const row = el("div", "package-row");
    const cb = el("input", "pkg-check");
    cb.type = "checkbox";
    cb.checked = state.checkedPackages.has(p.name);
    cb.title = "Für ein Paketprofil anhaken";
    cb.addEventListener("change", () => {
      if (cb.checked) state.checkedPackages.add(p.name);
      else state.checkedPackages.delete(p.name);
      updateCheckedCount();
    });
    row.append(cb, el("span", "package-name", p.name));
    const status = !p.installed ? "nicht installiert" : p.disabled ? "deaktiviert" : "aktiv";
    row.append(el("span", "badge " + (!p.installed ? "off" : p.disabled ? "warn" : "good"), status));

    const actions = el("div", "package-actions");
    const add = (label, op, cls) => {
      const b = el("button", cls || "", label);
      b.type = "button";
      b.addEventListener("click", () => packageAction(op, p.name));
      actions.append(b);
    };
    if (p.installed && !p.disabled) add("Deaktivieren", "disable");
    if (p.disabled) add("Aktivieren", "enable");
    if (p.installed) add("Deinstallieren", "uninstall");
    row.append(actions);
    list.append(row);
  }
}

const PACKAGE_OP_LABELS = { disable: "Deaktivieren", enable: "Aktivieren", uninstall: "Deinstallieren" };

async function packageAction(op, pkg) {
  const box = $("package-results");
  await runAction(box, "package", { op, pkg }, { label: `Paket ${PACKAGE_OP_LABELS[op] || op}: ${pkg}` });
  await loadPackages(true);
}

function updateCheckedCount() {
  $("package-checked").textContent = `${state.checkedPackages.size} angehakt`;
}

// ---------- package profiles ----------

async function loadProfiles() {
  const list = $("profile-list");
  try {
    const data = await api("/api/profiles");
    state.profiles = data.profiles || [];
    renderProfiles();
  } catch (err) {
    showMessage(list, err.message);
  }
}

function renderProfiles() {
  const list = $("profile-list");
  list.textContent = "";
  $("profiles-count").textContent = state.profiles.length ? `${state.profiles.length} Profil(e)` : "";
  if (state.profiles.length === 0) {
    list.append(el("p", "empty", "Noch keine Profile gespeichert."));
    return;
  }

  for (const p of state.profiles) {
    const row = el("div", "profile-row");
    const info = el("div", "profile-info");
    info.title = p.packages.join("\n");
    info.append(el("strong", "", p.name), el("span", "muted", `${p.packages.length} Paket(e)`));

    const actions = el("div", "profile-actions");
    const add = (label, cls, fn) => {
      const b = el("button", cls, label);
      b.type = "button";
      b.addEventListener("click", fn);
      actions.append(b);
    };
    add("Deaktivieren", "", () => applyProfile(p, "disable"));
    add("Deinstallieren", "", () => applyProfile(p, "uninstall"));
    add("Löschen", "danger", () => deleteProfile(p));
    row.append(info, actions);
    list.append(row);
  }
}

async function saveProfile() {
  const box = $("results-profiles");
  const name = $("profile-name").value.trim();
  const packages = [...state.checkedPackages];
  if (!name) {
    showMessage(box, "Bitte einen Profilnamen eingeben.");
    $("profile-name").focus();
    return;
  }
  if (packages.length === 0) {
    showMessage(box, "Bitte mindestens ein Paket in der Paketliste anhaken.");
    return;
  }
  const label = `Profil speichern: ${name}`;
  const opId = newOpId();
  consoleStart(label, 0, opId);
  try {
    const data = await trackedJson(opId, "/api/profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, packages }),
    });
    state.profiles = data.profiles || [];
    const how = data.replaced ? "aktualisiert" : "gespeichert";
    const msg = `Profil „${data.profile.name}“ ${how}: ${data.profile.packages.length} Paket(e).`;
    showMessage(box, msg, "ok");
    consoleOpFinish(opId, true, msg);
    $("profile-name").value = "";
    renderProfiles();
  } catch (err) {
    consoleOpAbort(opId, label, err.message);
    showMessage(box, err.message);
  }
}

async function applyProfile(profile, mode) {
  const box = $("results-profiles");
  const label = `Profil „${profile.name}“: ${mode === "disable" ? "Deaktivieren" : "Deinstallieren"}`;
  await runAction(box, "profile", { id: profile.id, mode }, { label });
  await loadPackages(true);
}

async function deleteProfile(profile) {
  const box = $("results-profiles");
  const label = `Profil löschen: ${profile.name}`;
  const opId = newOpId();
  consoleStart(label, 0, opId);
  try {
    const data = await trackedJson(opId, `/api/profiles/${encodeURIComponent(profile.id)}`, { method: "DELETE" });
    state.profiles = data.profiles || [];
    const msg = `Profil „${profile.name}“ gelöscht.`;
    showMessage(box, msg, "ok");
    consoleOpFinish(opId, true, msg);
    renderProfiles();
  } catch (err) {
    consoleOpAbort(opId, label, err.message);
    showMessage(box, err.message);
  }
}

// ---------- events ----------

$("btn-refresh").addEventListener("click", () => {
  refresh({ track: true });
  if (pageFromHash() === "mcp") void loadMcpStatus();
});

$("select-all").addEventListener("change", () => {
  const on = $("select-all").checked;
  state.selected.clear();
  if (on) for (const d of state.devices) state.selected.add(d.serial);
  renderDevices();
  updateSelection();
});

$("btn-info").addEventListener("click", () => runAction($("results-info"), "info", {}, { label: "Info lesen" }));

// ---------- curated shell command guide ----------

const SHELL_RISK_INFO = {
  data: {
    badge: "Warnung: Löscht Daten",
    title: "Achtung: Dieser Befehl kann Daten löschen",
    text: "Dieser Befehl kann Daten löschen. Das lässt sich oft nicht rückgängig machen.",
  },
  device: {
    badge: "Warnung: Ändert Gerät",
    title: "Achtung: Dieser Befehl kann das Gerät verändern",
    text: "Dieser Befehl kann Einstellungen, Dateien oder den Zustand des Geräts verändern.",
  },
};

function shellRisk(level, text) {
  const info = SHELL_RISK_INFO[level];
  return { level, badge: info.badge, title: info.title, text: text || info.text };
}

/** Find warnings for a command the user typed. Returns null for read-only commands. */
function detectShellRisk(raw) {
  const command = String(raw || "").trim();
  if (!command || command.startsWith("#")) return null;
  const segments = command
    .split(/\r?\n|;|&&|\|\||\|/)
    .map((part) => part.trim())
    .filter(Boolean);
  let risk = null;
  for (const segment of segments) {
    const hit = classifyShellSegment(segment);
    if (!hit) continue;
    if (!risk || (risk.level !== "data" && hit.level === "data")) risk = hit;
  }
  return risk;
}

function classifyShellSegment(segment) {
  const clean = segment.trim();
  if (!clean || clean.startsWith("#")) return null;
  const tokens = clean.split(/\s+/).map((token) => token.replace(/^["']+|["']+$/g, ""));
  let cmd = tokens.shift() || "";
  if (cmd.includes("/")) cmd = cmd.split("/").pop();
  while (["env", "command", "nohup", "time", "builtin"].includes(cmd)) {
    if (cmd === "env") while (tokens[0] && tokens[0].includes("=")) tokens.shift();
    if (tokens.length === 0) return null;
    cmd = tokens.shift();
    if (cmd.includes("/")) cmd = cmd.split("/").pop();
  }
  if (cmd === "toybox" || cmd === "busybox") {
    let applet = tokens.shift() || "";
    while (applet.startsWith("-")) {
      if (applet === "-h" || applet === "--help" || applet === "--long") return null;
      applet = tokens.shift() || "";
    }
    if (!applet) return null;
    cmd = applet;
  }
  const sub = (tokens[0] || "").toLowerCase();
  const lower = tokens.map((token) => token.toLowerCase());

  if (/(^|[^>0-9])>{1,2}\s*(?!\/dev\/null\b)\S/.test(clean)) {
    return shellRisk("device", "Leitet Ausgabe in eine Datei um und kann vorhandene Dateien überschreiben.");
  }

  if (["rm", "rmdir", "unlink", "shred", "truncate", "wipe", "mkswap", "blkdiscard"].includes(cmd)) {
    return shellRisk(
      "data",
      cmd === "rm" ? "Löscht Dateien oder Ordner endgültig. Es gibt keinen Papierkorb." : "Löscht Daten auf dem Gerät. Das lässt sich oft nicht rückgängig machen.",
    );
  }
  if (cmd.startsWith("mkfs")) return shellRisk("data", "Formatiert ein Dateisystem und löscht dabei alle Daten darauf.");
  if (cmd === "dd" && tokens.some((token) => token.startsWith("of="))) {
    return shellRisk("data", "Schreibt Daten in eine Datei oder ein Gerät und kann vorhandene Daten überschreiben.");
  }
  if (cmd === "sqlite3") return shellRisk("data", "Kann Daten in einer SQLite-Datenbank ändern oder löschen.");
  if (cmd === "su") return shellRisk("data", "Führt Befehle als Root aus. Damit lassen sich Daten und Systemdateien ändern oder löschen.");
  if (cmd === "find" && lower.includes("-delete")) return shellRisk("data", "Löscht alle gefundenen Dateien und Ordner.");

  const deviceTexts = {
    cp: "Kopiert Dateien und kann vorhandene Dateien überschreiben.",
    mv: "Verschiebt oder überschreibt Dateien.",
    mkdir: "Erstellt Ordner auf dem Gerät.",
    touch: "Erstellt oder ändert Dateien.",
    tee: "Schreibt in Dateien und kann vorhandene Daten überschreiben.",
    tar: "Erstellt oder entpackt ein Archiv und schreibt Dateien.",
    chmod: "Ändert Dateirechte. Falsche Rechte können Dateien unbrauchbar machen.",
    chown: "Ändert Dateibesitzer. Falsche Rechte können das System stören.",
    ln: "Erstellt Verknüpfungen und kann Dateien überschreiben.",
    install: "Kopiert Dateien und setzt Rechte.",
    mknod: "Erstellt Gerätedateien. Meist nur mit Root.",
    ifconfig: "Kann Netzwerkschnittstellen ändern.",
    hostname: "Kann den Gerätenamen ändern.",
    insmod: "Lädt ein Kernelmodul. Meist nur mit Root.",
    rmmod: "Entfernt ein Kernelmodul. Meist nur mit Root.",
    modprobe: "Lädt oder entfernt Kernelmodule. Meist nur mit Root.",
    swapon: "Aktiviert eine Auslagerungsdatei oder Partition.",
    swapoff: "Deaktiviert eine Auslagerungsdatei oder Partition.",
    restorecon: "Ändert SELinux-Labels von Dateien.",
    load_policy: "Lädt eine neue SELinux-Regel.",
    runcon: "Führt einen Befehl in einem anderen SELinux-Kontext aus.",
    vconfig: "Ändert virtuelle Netzwerkschnittstellen.",
    tunctl: "Erstellt oder entfernt virtuelle Netzwerkschnittstellen.",
    sendevent: "Sendet rohe Eingabeereignisse direkt an ein Eingabegerät.",
    input: "Simuliert Eingaben und kann Apps, Einstellungen oder Daten verändern.",
    screencap: "Schreibt eine Bilddatei auf das Gerät.",
    screenrecord: "Schreibt eine Videodatei auf das Gerät.",
    bugreport: "Erzeugt einen großen Fehlerbericht und schreibt Dateien.",
    atrace: "Zeichnet ein System-Trace auf und erzeugt Dateien.",
    monkey: "Sendet zufällige Eingaben und kann App- oder Gerätezustand verändern.",
    setprop: "Ändert eine System-Eigenschaft. Viele Eigenschaften brauchen Root.",
    reboot: "Startet das Gerät neu. Nicht gespeicherte Daten können verloren gehen.",
    locksettings: "Kann Einstellungen der Bildschirmsperre ändern.",
    dpm: "Ändert Geräteverwaltung, Gerätebesitzer oder Profilbesitzer.",
    bmgr: "Kann Sicherungen starten oder Backup-Daten ändern.",
    "run-as": "Führt einen Befehl mit App-Rechten aus. Kann App-Daten ändern oder löschen.",
    setenforce: "Schaltet den SELinux-Schutz um. Abschalten senkt die Sicherheit.",
  };
  if (Object.prototype.hasOwnProperty.call(deviceTexts, cmd)) return shellRisk("device", deviceTexts[cmd]);

  if (cmd === "mount") {
    return tokens.length > 0 ? shellRisk("device", "Hängt Dateisysteme ein oder neu ein und kann Systemdateien verändern.") : null;
  }
  if (cmd === "sed") {
    return lower.some((token) => token === "-i" || token.startsWith("-i"))
      ? shellRisk("device", "Ändert Dateien direkt auf dem Gerät.")
      : null;
  }
  if (cmd === "svc") {
    return sub === "help" ? null : shellRisk("device", "Schaltet WLAN, Daten, Bluetooth oder Energieeinstellungen um.");
  }
  if (cmd === "settings") {
    if (!sub || sub === "help" || sub === "get" || sub === "list" || sub === "has") return null;
    return shellRisk("device", "Ändert Android-Einstellungen. Das kann Bedienung und Verhalten des Geräts verändern.");
  }
  if (cmd === "wm") {
    if (!sub || sub === "help") return null;
    if ((sub === "size" || sub === "density") && tokens.length === 1) return null;
    return shellRisk("device", "Kann Auflösung, Pixeldichte oder Fenstereinstellungen verändern.");
  }
  if (cmd === "device_config") {
    if (!sub || sub === "help" || sub === "list" || sub === "get") return null;
    return shellRisk("device", "Kann Geräte-Konfiguration oder Feature-Flags ändern.");
  }
  if (cmd === "am") {
    if (!sub || sub === "help") return null;
    return shellRisk("device", "Kann Apps starten, beenden, Befehle senden oder den Gerätezustand ändern.");
  }
  if (cmd === "pm") {
    if (!sub || sub === "help" || sub === "list" || sub === "path" || sub === "dump" || sub.startsWith("get-") || sub.startsWith("query-") || sub === "resolve-activity") {
      return null;
    }
    if (sub === "clear") return shellRisk("data", "Löscht alle Daten und Einstellungen der App. Das lässt sich nicht rückgängig machen.");
    if (sub === "uninstall" || sub === "delete") {
      if (lower.includes("-k") || lower.includes("--keep-data")) {
        return shellRisk("device", "Deinstalliert die App. Mit -k bleiben ihre Daten erhalten.");
      }
      return shellRisk("data", "Deinstalliert die App und löscht auch ihre Daten.");
    }
    return shellRisk("device", "Ändert Pakete, Berechtigungen oder App-Zustand.");
  }
  if (cmd === "appops") {
    if (!sub || sub === "help" || sub === "get" || sub === "query") return null;
    return shellRisk("device", "Kann App-Ops und App-Berechtigungen ändern.");
  }
  if (cmd === "content") {
    if (!sub || sub === "help" || sub === "query" || sub === "read" || sub === "gettype") return null;
    if (sub === "delete") return shellRisk("data", "Löscht Daten über einen ContentProvider.");
    return shellRisk("device", "Kann Daten über einen ContentProvider ändern.");
  }
  if (cmd === "ime") {
    if (!sub || sub === "help" || sub === "list" || sub === "-s") return null;
    return shellRisk("device", "Kann Tastaturen aktivieren oder umstellen.");
  }
  if (cmd === "uiautomator") {
    return sub === "dump" ? shellRisk("device", "Schreibt eine XML-Datei auf das Gerät.") : null;
  }
  if (cmd === "service") {
    return sub === "call" ? shellRisk("device", "Ruft eine Systemfunktion auf und kann den Gerätezustand verändern.") : null;
  }
  if (cmd === "logcat") {
    return lower.includes("-c") || lower.includes("--clear") ? shellRisk("data", "Löscht die Logpuffer des Geräts.") : null;
  }
  if (cmd === "cmd") {
    let idx = 0;
    while (lower[idx] === "-w") idx++;
    const service = lower[idx] || "";
    const rest = lower.slice(idx + 1);
    if (!service || service === "-l" || rest.includes("help")) return null;
    const action = rest[0] || "";
    if (!action) return null;
    if (service === "package") {
      if (action === "list" || action === "path" || action === "dump" || action === "resolve-activity" || action.startsWith("get-") || action.startsWith("query-")) {
        return null;
      }
      if (action === "clear" || action === "uninstall" || action === "delete") {
        return shellRisk("data", "Kann App-Daten oder ganze Pakete löschen.");
      }
      return shellRisk("device", "Kann Pakete installieren, ändern oder Profile schreiben.");
    }
    if (service === "activity") {
      if (["help", "get-config", "get-current-user", "top"].includes(action)) return null;
      return shellRisk("device", "Kann Apps starten, beenden oder Activity-Zustand ändern.");
    }
    if (service === "wifi") {
      if (action === "status" || action === "help" || action.startsWith("list-") || action.startsWith("get-") || action.startsWith("is-")) {
        return null;
      }
      return shellRisk("device", "Kann WLAN ein- oder ausschalten und Einstellungen ändern.");
    }
    if (service === "connectivity") {
      if (action === "airplane-mode" && !rest.slice(1).some((item) => item === "enable" || item === "disable")) return null;
      return shellRisk("device", "Kann Flugmodus oder Netzwerkzustand ändern.");
    }
    if (service === "notification") {
      if (action === "list" || action === "help") return null;
      return shellRisk("device", "Kann Benachrichtigungen steuern oder ändern.");
    }
    if (service === "bluetooth_manager") {
      return shellRisk("device", "Kann Bluetooth ein- oder ausschalten.");
    }
    return shellRisk("device", "Kann einen Systemdienst steuern und den Gerätezustand verändern.");
  }
  return null;
}

const shellGuideCategoryTitle = (id) =>
  (window.SHELL_COMMAND_GUIDE?.categories || []).find((category) => category.id === id)?.title || "";

const shellGuideSearchText = (entry) =>
  [
    entry.command,
    entry.title,
    entry.description,
    entry.warning || "",
    entry.risk === "data" ? "löscht daten warnung" : entry.risk === "device" ? "ändert gerät warnung" : "",
    shellGuideCategoryTitle(entry.category),
    ...(entry.examples || []),
  ]
    .join(" ")
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

function renderShellGuide() {
  const guide = window.SHELL_COMMAND_GUIDE;
  const box = $("shell-guide");
  const count = $("shell-guide-count");
  if (!guide || !box) return;
  const query = $("shell-guide-search").value.trim().toLocaleLowerCase("de").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const tokens = query.split(/\s+/).filter(Boolean);
  const categoryId = $("shell-guide-category").value;
  const all = guide.commands || [];
  box.textContent = "";
  let shown = 0;
  for (const category of guide.categories || []) {
    if (categoryId && category.id !== categoryId) continue;
    const entries = all.filter((entry) => entry.category === category.id && tokens.every((token) => shellGuideSearchText(entry).includes(token)));
    if (entries.length === 0) continue;
    shown += entries.length;
    const group = el("section", "shell-guide-group");
    const head = el("div", "shell-guide-group-head");
    head.append(el("h4", "", category.title), el("span", "muted", `${entries.length} ${entries.length === 1 ? "Befehl" : "Befehle"}`));
    group.append(head);
    const grid = el("div", "shell-cmd-grid");
    for (const entry of entries) {
      const card = el("article", "shell-cmd-card" + (entry.risk ? ` risk-${entry.risk}` : ""));
      card.append(el("code", "shell-cmd-name", entry.command), el("strong", "shell-cmd-title", entry.title));
      if (entry.risk) {
        const info = SHELL_RISK_INFO[entry.risk];
        const warning = el("div", `shell-cmd-warning ${entry.risk}`);
        warning.append(el("strong", "shell-cmd-warning-title", info.badge), el("span", "shell-cmd-warning-text", entry.warning || info.text));
        card.append(warning);
      }
      card.append(el("p", "shell-cmd-desc", entry.description));
      const examples = el("div", "shell-cmd-examples");
      for (const example of entry.examples || []) {
        const row = el("div", "shell-cmd-example");
        row.append(el("code", "", example));
        const use = el("button", "", "Einsetzen");
        use.type = "button";
        use.title = "Beispiel in das Shell-Feld oben übernehmen";
        use.addEventListener("click", () => {
          const input = $("shell-cmd");
          input.value = example;
          renderShellCommandRisk(false);
          input.focus({ preventScroll: true });
          input.select();
          input.scrollIntoView({ block: "center", behavior: "smooth" });
        });
        row.append(use);
        examples.append(row);
      }
      card.append(examples);
      grid.append(card);
    }
    group.append(grid);
    box.append(group);
  }
  count.textContent =
    shown === 0
      ? `Keine Befehle passen zur Suche (${all.length} in der Übersicht).`
      : `${shown} von ${all.length} Befehlen angezeigt.`;
  if (shown === 0) {
    box.append(el("p", "empty", "Keine Befehle gefunden. Prüfe die Schreibweise oder klicke auf „Zurücksetzen“."));
  }
}

function initShellGuide() {
  const guide = window.SHELL_COMMAND_GUIDE;
  const search = $("shell-guide-search");
  const category = $("shell-guide-category");
  if (!guide || !search || !category) return;
  const all = el("option", "", "Alle Kategorien");
  all.value = "";
  category.append(all);
  for (const item of guide.categories || []) {
    const option = el("option", "", item.title);
    option.value = item.id;
    category.append(option);
  }
  search.addEventListener("input", renderShellGuide);
  category.addEventListener("change", renderShellGuide);
  $("btn-shell-guide-reset").addEventListener("click", () => {
    search.value = "";
    category.value = "";
    renderShellGuide();
    search.focus();
  });
  renderShellGuide();
  renderShellCommandRisk(false);
}

let pendingShellCommand = null;

function runShellCommand(command) {
  const box = $("results-shell");
  runAction(box, "shell", { command }, { label: `Shell: ${command}` });
}

function renderShellCommandRisk(showActions = false) {
  const box = $("shell-cmd-warning");
  const input = $("shell-cmd");
  if (!box || !input) return;
  const command = input.value.trim();
  const risk = detectShellRisk(command);
  box.textContent = "";
  if (!risk) {
    box.hidden = true;
    box.className = "shell-warning";
    if (!showActions) pendingShellCommand = null;
    return;
  }
  const info = SHELL_RISK_INFO[risk.level];
  box.hidden = false;
  box.className = `shell-warning ${risk.level}`;
  const head = el("div", "shell-warning-head");
  head.append(el("span", "shell-warning-badge", info.badge), el("strong", "shell-warning-title", risk.title));
  box.append(head, el("p", "shell-warning-text", risk.text));
  if (!showActions) {
    pendingShellCommand = null;
    return;
  }
  pendingShellCommand = command;
  const actions = el("div", "shell-warning-actions");
  const confirm = el("button", "danger", "Trotzdem ausführen");
  confirm.type = "button";
  confirm.id = "btn-shell-confirm";
  confirm.addEventListener("click", () => {
    const current = $("shell-cmd").value.trim();
    if (!current || current !== pendingShellCommand) {
      renderShellCommandRisk(true);
      return;
    }
    pendingShellCommand = null;
    box.hidden = true;
    box.textContent = "";
    runShellCommand(current);
  });
  const cancel = el("button", "", "Abbrechen");
  cancel.type = "button";
  cancel.id = "btn-shell-cancel";
  cancel.addEventListener("click", () => {
    pendingShellCommand = null;
    renderShellCommandRisk(false);
    $("shell-cmd").focus();
  });
  actions.append(confirm, cancel);
  box.append(actions);
  cancel.focus();
}

function requestShellRun() {
  const input = $("shell-cmd");
  const box = $("results-shell");
  const command = input.value.trim();
  if (!command) {
    showMessage(box, "Bitte einen Shell-Befehl eingeben.");
    return;
  }
  if (detectShellRisk(command)) {
    renderShellCommandRisk(true);
    return;
  }
  pendingShellCommand = null;
  $("shell-cmd-warning").hidden = true;
  runShellCommand(command);
}

$("btn-shell").addEventListener("click", requestShellRun);
$("shell-cmd").addEventListener("input", () => renderShellCommandRisk(false));
$("shell-cmd").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("btn-shell").click();
});

$("btn-install").addEventListener("click", () => {
  const box = $("results-install");
  const file = $("apk-file").files[0];
  if (!file) {
    showMessage(box, "Bitte eine APK-Datei auswählen.");
    return;
  }
  const serials = requireSelection(box);
  if (!serials) return;
  const buildUrl = (targets) => `/api/install?serials=${encodeURIComponent(targets.join(","))}&name=${encodeURIComponent(file.name)}`;
  upload(buildUrl, serials, file, box, `APK installieren: ${file.name}`);
});

const REBOOT_LABELS = { system: "Neustart", recovery: "Recovery", download: "Download-Modus", bootloader: "Bootloader" };
for (const btn of document.querySelectorAll("[data-reboot]")) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.reboot;
    runAction($("results-reboot"), "reboot", { mode }, { label: `Neustart: ${REBOOT_LABELS[mode] || mode}` });
  });
}

$("btn-screenshot").addEventListener("click", () =>
  runAction($("results-screenshot"), "screenshot", {}, { screenshot: true, label: "Screenshot" }),
);

$("btn-scrcpy-start").addEventListener("click", async () => {
  await runAction($("results-scrcpy"), "scrcpy-start", {}, { label: "scrcpy starten" });
  refresh({ quiet: true });
});
$("btn-scrcpy-stop").addEventListener("click", async () => {
  await runAction($("results-scrcpy"), "scrcpy-stop", {}, { label: "scrcpy beenden" });
  refresh({ quiet: true });
});

/** Run an action that affects all devices and shows the result list. */
async function runScrcpyAll(action, busyText, emptyText, label) {
  const box = $("results-scrcpy");
  await withBusy(box, busyText, async () => {
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedJson(opId, "/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    const results = data.results || [];
    await refresh({ quiet: true });
    if (results.length === 0) {
      showMessage(box, emptyText, "muted");
      consoleOpFinish(opId, true, emptyText);
      return;
    }
    recordResults(label, results);
    renderResults(box, results);
    const okCount = results.filter((r) => r.ok).length;
    const failed = results.length - okCount;
    consoleOpFinish(opId, failed === 0, `${label}: ${okCount}/${results.length} OK${failed ? `, ${failed} Fehler` : ""}`);
  });
}

$("btn-scrcpy-start-all").addEventListener("click", () =>
  runScrcpyAll("scrcpy-start-all", "Spiegle alle verbundenen Geräte …", "Keine verbundenen Geräte gefunden.", "scrcpy alle spiegeln"),
);
$("btn-scrcpy-stop-all").addEventListener("click", () =>
  runScrcpyAll("scrcpy-stop-all", "Beende alle scrcpy-Fenster …", "Es laufen keine scrcpy-Fenster von AdbOrbit.", "scrcpy alle beenden"),
);

$("btn-packages").addEventListener("click", () => loadPackages());
$("package-search").addEventListener("input", renderPackages);

$("btn-upload-packages").addEventListener("click", () => {
  const box = $("package-results");
  const file = $("packages-upload").files[0];
  if (!file) {
    showMessage(box, "Bitte zuerst eine Textdatei auswählen.");
    return;
  }
  const label = `Eigene Paketliste senden: ${file.name}`;
  withBusy(box, `Lade ${file.name} …`, async () => {
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedUpload(opId, `/api/packages/upload?name=${encodeURIComponent(file.name)}`, file, `Paketliste ${file.name}`);
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    $("packages-upload").value = "";
    if (selectedSerials().length > 0) {
      await loadPackages(true);
    } else {
      $("packages-file-note").textContent = `Eigene Liste: ${data.count} Pakete aus ${data.packagesFile}`;
    }
    const msg = `Eigene Liste „${file.name}“ wird verwendet: ${data.count} Paket(e).`;
    showMessage(box, msg, "ok");
    consoleOpFinish(opId, true, msg);
    refresh({ quiet: true });
  });
});

$("btn-reset-packages").addEventListener("click", () => {
  const box = $("package-results");
  const label = "Standardliste aktivieren";
  withBusy(box, "Stelle Standardliste her …", async () => {
    const opId = newOpId();
    consoleStart(label, 0, opId);
    let data;
    try {
      data = await trackedJson(opId, "/api/packages/reset", { method: "POST" });
    } catch (err) {
      consoleOpAbort(opId, label, err.message);
      throw err;
    }
    if (selectedSerials().length > 0) {
      await loadPackages(true);
    } else {
      $("packages-file-note").textContent = data.exists
        ? `SamFw-Liste: ${data.count} Pakete aus ${data.packagesFile}`
        : `Datei ${data.packagesFile} nicht gefunden`;
    }
    const msg = `Standardliste wird verwendet: ${data.count} Paket(e) aus ${data.packagesFile}.`;
    showMessage(box, msg, "ok");
    consoleOpFinish(opId, true, msg);
    refresh({ quiet: true });
  });
});

$("btn-save-profile").addEventListener("click", saveProfile);
$("profile-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveProfile();
});

$("btn-push").addEventListener("click", () => {
  const box = $("results-push");
  const file = $("push-file").files[0];
  if (!file) {
    showMessage(box, "Bitte eine Datei auswählen.");
    return;
  }
  const serials = requireSelection(box);
  if (!serials) return;
  let remote = $("push-remote").value.trim();
  if (!remote) remote = `/sdcard/Download/${file.name}`;
  else if (remote.endsWith("/")) remote += file.name;
  if (!remote.startsWith("/")) {
    showMessage(box, "Der Zielpfad auf dem Gerät muss mit / beginnen.");
    return;
  }
  const buildUrl = (targets) => `/api/push?serials=${encodeURIComponent(targets.join(","))}&remote=${encodeURIComponent(remote)}&name=${encodeURIComponent(file.name)}`;
  upload(buildUrl, serials, file, box, `Push: ${file.name} → ${remote}`);
});

$("btn-pull").addEventListener("click", () => {
  const box = $("results-pull");
  const remote = $("pull-remote").value.trim();
  if (!remote) {
    showMessage(box, "Bitte einen Pfad auf dem Gerät angeben.");
    return;
  }
  runAction(box, "pull", { remote }, { label: `Pull: ${remote}` });
});

$("btn-tcpip").addEventListener("click", () => {
  const port = Number($("wireless-port").value) || 5555;
  runAction($("results-wireless"), "tcpip", { port }, { label: `Wireless-ADB TCP-Modus, Port ${port}` });
});

function wirelessAddress() {
  const box = $("results-wireless");
  const address = $("wireless-address").value.trim();
  if (!address) {
    showMessage(box, "Bitte eine Adresse im Format IP:Port angeben, z. B. 192.168.1.50:5555.");
    return null;
  }
  return address;
}
$("btn-connect").addEventListener("click", () => {
  const address = wirelessAddress();
  if (address) runAddressAction($("results-wireless"), "connect", { address }, `Wireless-ADB Verbinden: ${address}`);
});
$("btn-disconnect").addEventListener("click", () => {
  const address = wirelessAddress();
  if (address) runAddressAction($("results-wireless"), "disconnect", { address }, `Wireless-ADB Trennen: ${address}`);
});

$("btn-logcat").addEventListener("click", () => {
  const lines = Number($("logcat-lines").value) || 200;
  runAction($("results-logcat"), "logcat", { lines }, { label: `Logcat (${lines} Zeilen)` });
});

$("btn-export").addEventListener("click", async () => {
  const box = $("results-export");
  if (state.resultLog.length === 0) {
    showMessage(box, "Noch keine Ergebnisse vorhanden. Führe zuerst eine Aktion aus.");
    return;
  }
  const format = $("export-format").value;
  const label = "Ergebnisse exportieren";
  const opId = newOpId();
  consoleStart(label, 0, opId);
  try {
    const res = await runTracked(
      opId,
      () =>
        fetch("/api/export", {
          method: "POST",
          headers: { "content-type": "application/json", "X-AdbOrbit-Op": opId },
          body: JSON.stringify({ format, entries: state.resultLog }),
        }),
      (ev) => logServerEvent(opId, ev),
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Fehler ${res.status}`);
    }
    const name = res.headers.get("x-export-filename") || `adborbit-ergebnisse.${format === "text" ? "txt" : format}`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const msg = `Datei „${name}“ erstellt (${format === "text" ? "Text" : format.toUpperCase()}, ${state.resultLog.length} Aktion(en)).`;
    showMessage(box, msg, "ok");
    consoleOpFinish(opId, true, msg);
  } catch (err) {
    consoleOpAbort(opId, label, err.message);
    showMessage(box, err.message);
  }
});

// ---------- MCP page ----------

function agoText(ms) {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return "gerade eben";
  const s = Math.round(ms / 1000);
  if (s < 60) return `vor ${s} s`;
  return `vor ${Math.floor(s / 60)} min`;
}

function renderMcp() {
  const info = state.mcpInfo;
  if (!info) return;
  const active = info.active === true;
  const badge = $("mcp-badge");
  badge.textContent = active ? "MCP aktiv" : "MCP nicht aktiv";
  badge.className = "badge " + (active ? "good" : "off");
  const seconds = Math.round((Number(info.activeWindowMs) || 60000) / 1000);
  $("mcp-state-note").textContent = active
    ? `MCP ist aktiv. Letzte Anfrage ${agoText(info.lastActivityAgoMs)}. Aktiv heißt: eine MCP-Anfrage in den letzten ${seconds} Sekunden.`
    : `MCP ist nicht aktiv. In den letzten ${seconds} Sekunden kam keine MCP-Anfrage an.`;

  const rows = [
    ["HTTP-Adresse", info.httpEndpoint],
    ["stdio-Befehl", info.stdioCommand],
    ["Server", `${info.server?.name ?? "AdbOrbit"} ${info.server?.version ?? ""}`.trim()],
    ["Protokollversionen", (info.protocolVersions || []).join(", ")],
    ["Letzte MCP-Anfrage", info.lastActivityAt ? `${timeText(info.lastActivityAt)} (${agoText(info.lastActivityAgoMs)})` : "noch keine"],
    ["Letzter Aufruf", info.lastCall || "–"],
    ["Anfragen an /mcp", String(info.httpRequests ?? 0)],
    ["API-Aufrufe über MCP", String(info.actions ?? 0)],
    ["Werkzeuge", String((info.tools || []).length)],
  ];
  const box = $("mcp-info");
  box.textContent = "";
  const dl = el("dl", "mcp-grid");
  for (const [key, value] of rows) {
    dl.append(el("dt", "", key));
    dl.append(el("dd", "", value));
  }
  box.append(dl);

  const list = $("mcp-tools");
  list.textContent = "";
  for (const tool of info.tools || []) {
    const card = el("div", "mcp-tool");
    card.append(el("strong", "", tool.name));
    card.append(el("p", "", tool.description || ""));
    list.append(card);
  }
}

async function loadMcpStatus() {
  try {
    state.mcpInfo = await api("/api/mcp/status");
    renderMcp();
  } catch (err) {
    $("mcp-state-note").textContent = `MCP-Status konnte nicht geladen werden: ${err.message}`;
  }
}

$("btn-mcp-reload").addEventListener("click", () => loadMcpStatus());
$("btn-console-clear").addEventListener("click", clearConsole);

// ---------- disclaimer ----------

function initDisclaimer() {
  const overlay = $("disclaimer");
  const check = $("disclaimer-check");
  const accept = $("btn-disclaimer-accept");
  if (!overlay || !check || !accept) return;
  const regions = [document.querySelector(".topbar"), document.querySelector("main"), $("console")];
  const lock = (locked) => {
    for (const region of regions) if (region) region.inert = locked;
    document.body.classList.toggle("disclaimer-open", locked);
  };
  lock(true);
  check.addEventListener("change", () => {
    accept.disabled = !check.checked;
  });
  accept.addEventListener("click", () => {
    if (!check.checked) return;
    lock(false);
    overlay.hidden = true;
    check.checked = false;
    accept.disabled = true;
    const refreshButton = $("btn-refresh");
    if (refreshButton) refreshButton.focus();
  });
  check.focus();
}


const AUTO_REFRESH_MS = 4000;
const MCP_STATUS_POLL_MS = 2000;

window.addEventListener("resize", updateConsoleSummary);
initDisclaimer();
initShellGuide();
showPage();
consoleInfo("Konsole bereit. Aktionen und Fortschritt erscheinen hier.");
refresh();
updateCheckedCount();
updateExportCount();
loadProfiles();
loadEmulators();
// After a reload, show a pairing that is still running, not an old finished one.
api("/api/pair/status")
  .then((data) => {
    if (data.session && PAIR_ACTIVE.includes(data.session.state)) renderPair(data.session, data.svg);
  })
  .catch(() => {});
void pollMcpConsoleOps();
setInterval(() => {
  if (!document.hidden) void pollMcpConsoleOps();
}, MCP_CONSOLE_POLL_MS);
setInterval(() => {
  if (!document.hidden) refresh({ quiet: true });
}, AUTO_REFRESH_MS);
setInterval(() => {
  if (!document.hidden && pageFromHash() === "mcp") void loadMcpStatus();
}, MCP_STATUS_POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void pollMcpConsoleOps();
    refresh({ quiet: true });
    if (pageFromHash() === "mcp") void loadMcpStatus();
  }
});
