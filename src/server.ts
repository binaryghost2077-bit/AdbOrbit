import { join, basename } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  findAdb,
  listDevices,
  runAdb,
  runOnDevice,
  runOnDevices,
  stripBytes,
  type AdbResult,
  type DeviceResult,
  type RunOptions,
} from "./adb";
import { bootProgress, formatDeviceInfo, getDeviceInfo, getDeviceSummary } from "./device";
import {
  customPackagesFile,
  defaultPackagesFile,
  loadSamfwPackages,
  matchPackages,
  parsePackageList,
  parseSamfwPackages,
} from "./packages";
import { EXPORT_TYPES, exportFilename, formatCsv, formatJson, formatText, normalizeEntries } from "./export";
import { hintFor, isConnectFailure } from "./hints";
import { ScrcpyManager } from "./scrcpy";
import { EmulatorManager, type ActionResult } from "./emulator";
import { PairingManager, isPairActive } from "./wireless";
import { qrSvg } from "./qr";
import { ProgressHub, progressStorage, report } from "./progress";
import { createMcpServer, mcpOverview } from "./mcp";
import {
  defaultProfilesFile,
  loadProfiles,
  normalizePackages,
  removeProfile,
  saveProfiles,
  upsertProfile,
  type PackageProfile,
} from "./profiles";

const HOST = "127.0.0.1";
const PORT = Number.isFinite(Number(process.env.PORT)) && Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 8787;
const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const DOWNLOAD_DIR = join(process.cwd(), "downloads");
const scrcpy = new ScrcpyManager();
const emulators = new EmulatorManager();
const pairing = new PairingManager();
const progressHub = new ProgressHub();
// MCP endpoint: tools reach the running AdbOrbit server through its own HTTP API.
const mcp = createMcpServer({ baseUrl: process.env.ADBORBIT_URL?.trim() || `http://${HOST}:${PORT}` });
const MCP_ACTIVE_WINDOW_MS = 60_000;
const mcpState = { lastActivityAt: 0, lastCall: "", httpRequests: 0, actions: 0 };

/** Remember each HTTP MCP call for the MCP page. */
function noteMcpRequest(method: string, tool: string): void {
  mcpState.lastActivityAt = Date.now();
  mcpState.httpRequests++;
  mcpState.lastCall = method ? (tool ? `${method}: ${tool}` : method) : "Anfrage";
}

/** MCP is active when an MCP call arrived within the active window. */
function mcpStatus() {
  const now = Date.now();
  const last = mcpState.lastActivityAt;
  return {
    active: last > 0 && now - last <= MCP_ACTIVE_WINDOW_MS,
    activeWindowMs: MCP_ACTIVE_WINDOW_MS,
    lastActivityAt: last > 0 ? last : null,
    lastActivityAgoMs: last > 0 ? now - last : null,
    lastCall: mcpState.lastCall || null,
    httpRequests: mcpState.httpRequests,
    actions: mcpState.actions,
    httpEndpoint: `http://${HOST}:${PORT}/mcp`,
    stdioCommand: "bun run mcp",
    ...mcpOverview(),
  };
}

// The package list in use: an uploaded custom list, ADBORBIT_PACKAGES_FILE, or the SamFwTool list.
const CUSTOM_PACKAGES_FILE = customPackagesFile();
let activePackagesFile = defaultPackagesFile();
if (!process.env.ADBORBIT_PACKAGES_FILE?.trim() && (await Bun.file(CUSTOM_PACKAGES_FILE).exists())) {
  activePackagesFile = CUSTOM_PACKAGES_FILE;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function serveFile(name: string, type: string): Response {
  return new Response(Bun.file(join(PUBLIC_DIR, name)), {
    headers: { "content-type": type, "cache-control": "no-store" },
  });
}

// App-Icons: allowlist under /icons/ so no arbitrary file paths are served.
const ICON_TYPES: Record<string, string> = {
  "app-icon.svg": "image/svg+xml; charset=utf-8",
  "app-icon-180.png": "image/png",
  "app-icon-192.png": "image/png",
  "app-icon-512.png": "image/png",
  "app-icon-adaptive-foreground.svg": "image/svg+xml; charset=utf-8",
  "app-icon-adaptive-background.svg": "image/svg+xml; charset=utf-8",
  "app-icon-adaptive-foreground-432.png": "image/png",
};

/** Keep only serials that adb sees right now. */
async function resolveSerials(raw: string[]): Promise<string[]> {
  if (raw.length === 0) throw new HttpError(400, "Kein Gerät ausgewählt.");
  const devices = await listDevices();
  const known = new Set(devices.map((d) => d.serial));
  const valid = raw.filter((s) => known.has(s));
  if (valid.length === 0) throw new HttpError(400, "Die gewählten Geräte sind nicht mehr verbunden.");
  return valid;
}

function splitSerials(value: string | null): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function readBody(req: Request): Promise<Uint8Array> {
  const buf = await req.arrayBuffer();
  if (buf.byteLength === 0) throw new HttpError(400, "Die Datei ist leer.");
  return new Uint8Array(buf);
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_.-]/g, "_") || "datei";
}

/** Remove binary data and add a German hint for failed results. */
function withHints(results: AdbResult[]): Array<Omit<AdbResult, "stdoutBytes"> & { hint: string | null }> {
  return results.map((r) => ({ ...stripBytes(r), hint: hintFor(r) }));
}

function isPng(bytes: Uint8Array): boolean {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);
}

/** Percent between two marks for `done` of `total` steps. */
function pct(start: number, end: number, done: number, total: number): number {
  if (total <= 0) return end;
  return start + ((end - start) * done) / total;
}

/** Run adb on several devices at the same time and report each finished device. */
async function runDevicesTracked(
  serials: string[],
  args: string[] | ((serial: string) => string[]),
  opts: RunOptions,
  startPercent: number,
  endPercent: number,
  label: string,
): Promise<DeviceResult[]> {
  const total = serials.length;
  let done = 0;
  report(startPercent, `${label}: starte auf ${total} Gerät(en) …`);
  return Promise.all(
    serials.map(async (serial) => {
      const [res] = await runOnDevices([serial], args, opts);
      done++;
      const detail = res.ok ? undefined : (res.stderr || res.stdout || "fehlgeschlagen").trim().slice(0, 200);
      report(
        pct(startPercent, endPercent, done, total),
        `${serial}: ${res.ok ? `${label} OK` : `${label} fehlgeschlagen`} (${res.durationMs} ms)`,
        res.ok ? "ok" : "error",
        detail,
      );
      return res;
    }),
  );
}

// ---------- API: devices ----------

// First time the server saw an emulator that is still booting (serial -> ms since 1970).
const bootFirstSeen = new Map<string, number>();

async function apiDevices(): Promise<Response> {
  report(5, "Lese Geräteliste …");
  let devices;
  try {
    devices = await listDevices({ timeoutMs: 20000 });
  } catch (err) {
    const message = `adb nicht erreichbar: ${errorMessage(err)}`;
    report(100, message, "error");
    return json({ error: message }, 500);
  }

  const total = devices.length;
  let done = 0;
  report(30, `${total} Gerät(e) gefunden. Lese Details …`);
  const now = Date.now();
  const list = await Promise.all(
    devices.map(async (d) => {
      let item;
      let bootCompleted: boolean | null = null;
      if (d.state !== "device") {
        item = {
          serial: d.serial,
          state: d.state,
          product: d.product ?? null,
          model: d.model ?? null,
          android: null as string | null,
          batteryLevel: null as number | null,
          error: null as string | null,
        };
      } else {
        const s = await getDeviceSummary(d.serial, { timeoutMs: 8000 });
        bootCompleted = s.bootCompleted;
        item = {
          serial: d.serial,
          state: d.state,
          product: d.product ?? null,
          model: s.model ?? d.model ?? null,
          android: s.android,
          batteryLevel: s.batteryLevel,
          error: s.error,
        };
      }
      const firstSeenAt = bootFirstSeen.get(d.serial);
      const boot = bootProgress(d.serial, d.state, bootCompleted, firstSeenAt ?? now, now);
      if (boot.booting) {
        if (firstSeenAt === undefined) bootFirstSeen.set(d.serial, now);
      } else {
        bootFirstSeen.delete(d.serial);
      }
      const entry = { ...item, booting: boot.booting, bootPercent: boot.percent };
      done++;
      report(
        pct(30, 90, done, total),
        `${d.serial}: ${d.state === "device" ? "Details gelesen" : `Status ${d.state}`}`,
        d.state === "device" && !item.error ? "ok" : "info",
      );
      return entry;
    }),
  );
  const present = new Set(devices.map((d) => d.serial));
  for (const serial of [...bootFirstSeen.keys()]) {
    if (!present.has(serial)) bootFirstSeen.delete(serial);
  }

  return json({
    devices: list,
    adb: findAdb(),
    packagesFile: activePackagesFile,
    packagesFileExists: await Bun.file(activePackagesFile).exists(),
    scrcpy: scrcpy.list(),
  });
}

// ---------- API: packages ----------

async function apiPackages(serial: string): Promise<Response> {
  if (!serial) throw new HttpError(400, "Kein Gerät angegeben.");
  report(10, `${serial}: Lese Paketliste …`);
  const opts: RunOptions = { timeoutMs: 30000 };
  report(25, `${serial}: Lese installierte und deaktivierte Pakete …`);
  const [installedRes, disabledRes] = await Promise.all([
    runOnDevice(serial, ["shell", "pm", "list", "packages"], opts),
    runOnDevice(serial, ["shell", "pm", "list", "packages", "-d"], opts),
  ]);
  if (!installedRes.ok) {
    const message = (installedRes.stderr || installedRes.stdout || "Paketliste konnte nicht gelesen werden.").trim();
    report(100, `${serial}: ${message}`, "error");
    return json({ error: message }, 502);
  }

  const installed = parsePackageList(installedRes.stdout);
  const disabled = disabledRes.ok ? parsePackageList(disabledRes.stdout) : [];
  report(60, `${serial}: ${installed.length} Pakete auf dem Gerät. Gleiche mit ${basename(activePackagesFile)} ab …`);
  const known = await loadSamfwPackages(activePackagesFile);
  report(95, `${serial}: ${known.length} Pakete verglichen, ${installed.length} auf dem Gerät.`, "ok");

  return json({
    serial,
    known: matchPackages(known, installed, disabled),
    knownTotal: known.length,
    installedCount: installed.length,
    packagesFile: activePackagesFile,
    packagesFileExists: await Bun.file(activePackagesFile).exists(),
    custom: activePackagesFile === CUSTOM_PACKAGES_FILE,
  });
}

// ---------- API: own package list ----------

async function apiPackagesUpload(req: Request, url: URL): Promise<Response> {
  const name = (url.searchParams.get("name") ?? "").trim() || "pakete.txt";
  report(10, `Lese Paketliste „${name}“ …`);
  const buf = await req.arrayBuffer();
  if (buf.byteLength === 0) throw new HttpError(400, "Die Datei ist leer.");
  if (buf.byteLength > 1024 * 1024) throw new HttpError(400, "Die Datei ist zu groß (höchstens 1 MB).");

  const packages = parseSamfwPackages(new TextDecoder().decode(buf));
  if (packages.length === 0) {
    throw new HttpError(400, "Die Datei enthält keine gültigen Paketnamen. Nimm eine Zeile pro Paket, z. B. package:com.beispiel.app.");
  }

  report(60, `${packages.length} Paket(e) gefunden. Speichere Liste …`);
  await Bun.write(CUSTOM_PACKAGES_FILE, packages.map((p) => `package:${p}`).join("\n") + "\n");
  activePackagesFile = CUSTOM_PACKAGES_FILE;
  report(95, `Eigene Liste „${name}“ gespeichert: ${packages.length} Paket(e).`, "ok");
  return json({ packagesFile: activePackagesFile, custom: true, count: packages.length, name });
}

async function apiPackagesReset(): Promise<Response> {
  report(20, "Stelle Standardliste wieder her …");
  await rm(CUSTOM_PACKAGES_FILE, { force: true });
  activePackagesFile = defaultPackagesFile();
  const exists = await Bun.file(activePackagesFile).exists();
  report(50, `${basename(activePackagesFile)} lesen …`);
  const count = exists ? (await loadSamfwPackages(activePackagesFile)).length : 0;
  report(95, `Standardliste aktiv: ${count} Paket(e).`, "ok");
  return json({ packagesFile: activePackagesFile, custom: false, count, exists });
}

// ---------- API: package profiles ----------

async function apiProfileList(): Promise<Response> {
  return json({ profiles: await loadProfiles(), profilesFile: defaultProfilesFile() });
}

async function apiProfileSave(body: unknown): Promise<Response> {
  report(10, "Prüfe Profil …");
  const data = (body ?? {}) as { name?: unknown; packages?: unknown };
  const name = String(data.name ?? "").trim();
  if (!name) throw new HttpError(400, "Bitte einen Profilnamen eingeben.");
  if (name.length > 60) throw new HttpError(400, "Der Profilname ist zu lang (höchstens 60 Zeichen).");
  const packages = normalizePackages(Array.isArray(data.packages) ? data.packages : []);
  if (packages.length === 0) throw new HttpError(400, "Bitte mindestens ein Paket auswählen.");

  report(35, "Lese gespeicherte Profile …");
  const current = await loadProfiles();
  const existed = current.some((p) => p.name.toLowerCase() === name.toLowerCase());
  const { profiles, profile } = upsertProfile(current, name, packages);
  report(65, `Speichere Profil „${profile.name}“ mit ${packages.length} Paket(en) …`);
  await saveProfiles(profiles);
  report(95, `Profil „${profile.name}“ ${existed ? "aktualisiert" : "gespeichert"}.`, "ok");
  return json({ profiles, profile, replaced: existed });
}

async function apiProfileDelete(id: string): Promise<Response> {
  report(15, "Lese Profile …");
  const current = await loadProfiles();
  report(45, "Lösche Profil …");
  const profiles = removeProfile(current, id);
  if (profiles.length === current.length) throw new HttpError(404, "Profil nicht gefunden.");
  report(75, "Speichere Profile …");
  await saveProfiles(profiles);
  report(95, "Profil gelöscht.", "ok");
  return json({ profiles });
}

/** Apply a profile to several devices at the same time: disable or uninstall each package. */
async function applyProfile(
  serials: string[],
  profile: PackageProfile,
  mode: "disable" | "uninstall",
): Promise<Array<Omit<AdbResult, "stdoutBytes"> & { serial: string }>> {
  const totalOps = Math.max(1, serials.length * profile.packages.length);
  let doneOps = 0;
  let lastLogged = -1;
  const tick = (serial: string, pkg: string, outcome: string, ok: boolean) => {
    doneOps++;
    const percent = pct(10, 92, doneOps, totalOps);
    const rounded = Math.floor(percent);
    if (rounded > lastLogged || doneOps >= totalOps) {
      lastLogged = rounded;
      report(percent, `${serial}: ${pkg} – ${outcome}`, ok ? "ok" : "error");
    }
  };
  report(5, `Profil „${profile.name}“: ${profile.packages.length} Paket(e) auf ${serials.length} Gerät(en) …`);
  const results = await Promise.all(
    serials.map(async (serial) => {
      const start = performance.now();
      report(10, `${serial}: Lese Paketliste …`, "info");
      const listRes = await runOnDevice(serial, ["shell", "pm", "list", "packages"], { timeoutMs: 30000 });
      if (!listRes.ok) {
        report(92, `${serial}: Paketliste konnte nicht gelesen werden.`, "error");
        return {
          serial,
          ok: false,
          exitCode: listRes.exitCode,
          stdout: "",
          stderr: (listRes.stderr || listRes.stdout || "Paketliste konnte nicht gelesen werden.").trim(),
          durationMs: Math.round(performance.now() - start),
          timedOut: listRes.timedOut,
        };
      }

      const installed = new Set(parsePackageList(listRes.stdout));
      const lines: string[] = [];
      const errors: string[] = [];
      let done = 0;
      let skipped = 0;
      let failed = 0;
      let timedOut = false;

      for (const pkg of profile.packages) {
        if (!installed.has(pkg)) {
          lines.push(`${pkg}: nicht installiert (übersprungen)`);
          skipped++;
          tick(serial, pkg, "nicht installiert (übersprungen)", true);
          continue;
        }
        const args =
          mode === "disable"
            ? ["shell", "pm", "disable-user", "--user", "0", pkg]
            : ["shell", "pm", "uninstall", "--user", "0", pkg];
        const res = await runOnDevice(serial, args, { timeoutMs: 30000 });
        const text = (res.stdout || res.stderr).trim().replace(/\s+/g, " ");
        const bad =
          !res.ok || res.timedOut || /^Failure\b/i.test(text) || /\bFailure \[/i.test(text) || /^Error:/im.test(text) || /Exception/i.test(text);
        if (bad) {
          failed++;
          if (res.timedOut) timedOut = true;
          lines.push(`${pkg}: Fehler`);
          errors.push(`${pkg}: ${text || res.stderr.trim() || "fehlgeschlagen"}`);
          tick(serial, pkg, "Fehler", false);
        } else {
          done++;
          lines.push(`${pkg}: ${text || "OK"}`);
          tick(serial, pkg, "OK", true);
        }
      }

      lines.push(`Fertig: ${done} geändert, ${skipped} nicht installiert, ${failed} Fehler`);
      return {
        serial,
        ok: failed === 0,
        exitCode: failed === 0 ? 0 : 1,
        stdout: lines.join("\n"),
        stderr: errors.join("\n"),
        durationMs: Math.round(performance.now() - start),
        timedOut,
      };
    }),
  );
  report(95, `Profil „${profile.name}“ angewendet: ${results.filter((r) => r.ok).length}/${results.length} Gerät(e) OK.`, results.every((r) => r.ok) ? "ok" : "error");
  return results;
}

// ---------- API: actions ----------

/** Start scrcpy for each serial and build one result per device. */
async function scrcpyStartResults(
  serials: string[],
  devices: Array<{ serial: string; state: string }>,
  startPercent = 20,
  endPercent = 92,
): Promise<DeviceResult[]> {
  const states = new Map(devices.map((d) => [d.serial, d.state]));
  const total = serials.length;
  let done = 0;
  return Promise.all(
    serials.map(async (serial): Promise<DeviceResult> => {
      const start = performance.now();
      const base = { serial, stdoutBytes: new Uint8Array(), timedOut: false };
      if (states.get(serial) !== "device") {
        done++;
        report(pct(startPercent, endPercent, done, total), `${serial}: scrcpy nicht gestartet (nicht verbunden)`, "error");
        return {
          ...base,
          ok: false,
          exitCode: 1,
          stdout: "",
          stderr: `Das Gerät ist nicht verbunden (Status: ${states.get(serial) ?? "unbekannt"}).`,
          durationMs: Math.round(performance.now() - start),
        };
      }
      const res = await scrcpy.start(serial);
      done++;
      report(
        pct(startPercent, endPercent, done, total),
        `${serial}: scrcpy ${res.ok ? "gestartet" : "fehlgeschlagen"}`,
        res.ok ? "ok" : "error",
        res.ok ? undefined : res.stderr,
      );
      return {
        ...base,
        ok: res.ok,
        exitCode: res.ok ? 0 : 1,
        stdout: res.message,
        stderr: res.ok ? "" : res.stderr,
        durationMs: Math.round(performance.now() - start),
      };
    }),
  );
}

/** Build the result of one scrcpy stop call. */
function scrcpyStopResult(serial: string, res: { ok: boolean; message: string }, durationMs: number): DeviceResult {
  return {
    serial,
    ok: res.ok,
    exitCode: res.ok ? 0 : 1,
    stdout: res.ok ? res.message : "",
    stderr: res.ok ? "" : res.message,
    stdoutBytes: new Uint8Array(),
    durationMs,
    timedOut: false,
  };
}

async function apiAction(body: unknown): Promise<Response> {
  const data = (body ?? {}) as { action?: unknown; serials?: unknown; params?: unknown };
  const action = String(data.action ?? "");
  const params = (data.params ?? {}) as Record<string, unknown>;
  const rawSerials = Array.isArray(data.serials) ? data.serials.map(String) : [];

  // Wireless connect and disconnect use an address, not a selected device.
  if (action === "connect" || action === "disconnect") {
    const address = String(params.address ?? "").trim();
    if (!/^[A-Za-z0-9_.-]+:\d{1,5}$/.test(address)) {
      throw new HttpError(400, "Bitte eine Adresse im Format IP:Port angeben, z. B. 192.168.1.50:5555.");
    }
    report(10, `${action === "connect" ? "Verbinde" : "Trenne"} mit ${address} …`);
    const res = await runAdb([action, address], { timeoutMs: 15000 });
    const ok = res.ok && !isConnectFailure(res.stdout);
    const detail = ok ? undefined : (res.stderr || res.stdout || "fehlgeschlagen").trim().slice(0, 200);
    report(
      92,
      ok
        ? `${action === "connect" ? "Verbunden mit" : "Getrennt von"} ${address}.`
        : `${action === "connect" ? "Verbinden" : "Trennen"} mit ${address} fehlgeschlagen.`,
      ok ? "ok" : "error",
      detail,
    );
    const checked: AdbResult = { ...res, ok, exitCode: ok ? res.exitCode : res.exitCode || 1 };
    return json({ results: [{ serial: address, ...stripBytes(checked), hint: hintFor(checked) }] });
  }

  // Mirror every connected device, also when no device is selected.
  if (action === "scrcpy-start-all") {
    report(10, "Suche verbundene Geräte …");
    const devices = await listDevices({ timeoutMs: 20000 });
    const connected = devices.filter((d) => d.state === "device").map((d) => d.serial);
    report(20, `${connected.length} verbundene(s) Gerät(e) gefunden. Starte scrcpy …`);
    const results = await scrcpyStartResults(connected, devices, 20, 92);
    report(95, `scrcpy: ${results.filter((r) => r.ok).length}/${results.length} Gerät(e) OK.`, results.every((r) => r.ok) ? "ok" : "error");
    return json({ results: withHints(results) });
  }

  // Stop all scrcpy windows that AdbOrbit started, also for devices that are not selected.
  if (action === "scrcpy-stop-all") {
    report(10, "Beende alle scrcpy-Fenster …");
    const stopped = await scrcpy.stopAll();
    report(95, `${stopped.length} scrcpy-Fenster beendet.`, "ok");
    return json({ results: stopped.map((r) => scrcpyStopResult(r.serial, r, 0)) });
  }

  report(5, "Prüfe Geräteauswahl …");
  const serials = await resolveSerials(rawSerials);
  report(8, `${serials.length} Gerät(e) ausgewählt.`);

  switch (action) {
    case "info": {
      const start = performance.now();
      const total = serials.length;
      let done = 0;
      report(10, `Lese Info von ${total} Gerät(en) …`);
      const infos = await Promise.all(
        serials.map(async (s) => {
          const deviceStart = performance.now();
          report(10, `${s}: Info lesen …`, "info");
          const info = await getDeviceInfo(s, { timeoutMs: 12000 });
          const durationMs = Math.round(performance.now() - deviceStart);
          done++;
          report(
            pct(10, 95, done, total),
            `${s}: ${info.error ? "Info fehlgeschlagen" : "Info gelesen"} (${durationMs} ms)`,
            info.error ? "error" : "ok",
            info.error ?? undefined,
          );
          return { info, durationMs };
        }),
      );
      return json({
        results: infos.map(({ info, durationMs }) => ({
          serial: info.serial,
          ok: !info.error,
          exitCode: info.error ? 1 : 0,
          stdout: info.error ? "" : formatDeviceInfo(info),
          stderr: info.error ?? "",
          durationMs,
          timedOut: false,
          hint: hintFor({ ok: !info.error, stderr: info.error ?? "" }),
        })),
        durationMs: Math.round(performance.now() - start),
      });
    }

    case "shell": {
      const command = String(params.command ?? "").trim();
      if (!command) throw new HttpError(400, "Bitte einen Shell-Befehl eingeben.");
      const results = await runDevicesTracked(serials, ["shell", command], { timeoutMs: 30000 }, 10, 95, `Shell: ${command}`);
      return json({ results: withHints(results) });
    }

    case "package": {
      const op = String(params.op ?? "");
      const pkg = String(params.pkg ?? "").trim();
      if (!["disable", "enable", "uninstall"].includes(op)) throw new HttpError(400, "Unbekannte Paket-Aktion.");
      if (!/^[A-Za-z0-9_.]+$/.test(pkg)) throw new HttpError(400, "Ungültiger Paketname.");
      const args =
        op === "disable"
          ? ["shell", "pm", "disable-user", "--user", "0", pkg]
          : op === "enable"
            ? ["shell", "pm", "enable", pkg]
            : ["shell", "pm", "uninstall", "--user", "0", pkg];
      const results = await runDevicesTracked(serials, args, { timeoutMs: 30000 }, 10, 95, `Paket ${op}: ${pkg}`);
      return json({ results: withHints(results) });
    }

    case "reboot": {
      const mode = String(params.mode ?? "system");
      if (!["system", "recovery", "download", "bootloader"].includes(mode)) {
        throw new HttpError(400, "Unbekannter Neustart-Modus.");
      }
      const args = mode === "system" ? ["reboot"] : ["reboot", mode];
      const results = await runDevicesTracked(serials, args, { timeoutMs: 15000 }, 10, 95, `Neustart (${mode})`);
      return json({ results: withHints(results) });
    }

    case "screenshot": {
      const results = await runDevicesTracked(serials, ["exec-out", "screencap", "-p"], { timeoutMs: 20000 }, 10, 95, "Screenshot");
      return json({
        results: results.map((r: DeviceResult) => {
          const clean = stripBytes(r);
          const ok = r.ok && isPng(r.stdoutBytes);
          const stderr = ok ? "" : clean.stderr || "Kein PNG-Bild vom Gerät erhalten.";
          return {
            ...clean,
            ok,
            stdout: "",
            stderr,
            dataUrl: ok ? `data:image/png;base64,${Buffer.from(r.stdoutBytes).toString("base64")}` : null,
            hint: hintFor({ ok, timedOut: r.timedOut, stderr }),
          };
        }),
      });
    }

    case "pull": {
      const remote = String(params.remote ?? "").trim();
      if (!remote) throw new HttpError(400, "Bitte einen Pfad auf dem Gerät angeben.");
      const name = basename(remote) || "datei";
      const total = serials.length;
      let done = 0;
      report(10, `Pull „${remote}“ von ${total} Gerät(en) …`);
      const results = await Promise.all(
        serials.map(async (serial) => {
          report(10, `${serial}: Hole ${remote} …`, "info");
          const dir = join(DOWNLOAD_DIR, safeName(serial));
          await mkdir(dir, { recursive: true });
          const target = join(dir, name);
          const res = await runOnDevice(serial, ["pull", remote, target], { timeoutMs: 120000 });
          done++;
          report(
            pct(10, 95, done, total),
            res.ok ? `${serial}: Gespeichert unter ${target}` : `${serial}: Pull fehlgeschlagen`,
            res.ok ? "ok" : "error",
            res.ok ? undefined : (res.stderr || res.stdout || "fehlgeschlagen").trim().slice(0, 200),
          );
          return { serial, ...stripBytes(res), data: { savedPath: res.ok ? target : null }, hint: hintFor(res) };
        }),
      );
      return json({ results });
    }

    case "logcat": {
      const lines = Math.min(5000, Math.max(1, Math.trunc(Number(params.lines) || 200)));
      const results = await runDevicesTracked(serials, ["logcat", "-d", "-t", String(lines)], { timeoutMs: 20000 }, 10, 95, `Logcat (${lines} Zeilen)`);
      return json({ results: withHints(results) });
    }

    case "tcpip": {
      const port = Math.trunc(Number(params.port) || 5555);
      if (port < 1 || port > 65535) throw new HttpError(400, "Der Port muss zwischen 1 und 65535 liegen.");
      const results = await runDevicesTracked(serials, ["tcpip", String(port)], { timeoutMs: 10000 }, 10, 95, `TCP-Modus Port ${port}`);
      return json({ results: withHints(results) });
    }

    case "scrcpy-start": {
      report(15, "Prüfe Geräte für scrcpy …");
      const devices = await listDevices();
      const results = await scrcpyStartResults(serials, devices, 20, 92);
      report(95, `scrcpy: ${results.filter((r) => r.ok).length}/${results.length} Gerät(e) OK.`, results.every((r) => r.ok) ? "ok" : "error");
      return json({ results: withHints(results) });
    }

    case "scrcpy-stop": {
      const total = serials.length;
      let done = 0;
      report(10, `Beende scrcpy für ${total} Gerät(e) …`);
      const results = await Promise.all(
        serials.map(async (serial) => {
          const start = performance.now();
          const res = await scrcpy.stop(serial);
          done++;
          report(pct(10, 95, done, total), `${serial}: scrcpy ${res.ok ? "beendet" : "nicht beendet"}`, res.ok ? "ok" : "error", res.ok ? undefined : res.message);
          return scrcpyStopResult(serial, res, Math.round(performance.now() - start));
        }),
      );
      return json({ results: withHints(results) });
    }

    case "profile": {
      const id = String(params.id ?? "");
      const mode = String(params.mode ?? "");
      if (mode !== "disable" && mode !== "uninstall") throw new HttpError(400, "Unbekannter Profil-Modus.");
      const profile = (await loadProfiles()).find((p) => p.id === id);
      if (!profile) throw new HttpError(404, "Profil nicht gefunden.");
      if (profile.packages.length === 0) throw new HttpError(400, "Das Profil enthält keine Pakete.");
      const results = await applyProfile(serials, profile, mode);
      return json({
        results: results.map((r) => ({ ...r, hint: hintFor(r) })),
        profile: { id: profile.id, name: profile.name },
      });
    }

    default:
      throw new HttpError(400, "Unbekannte Aktion.");
  }
}

// ---------- API: file uploads ----------

async function apiInstall(req: Request, url: URL): Promise<Response> {
  report(8, "Prüfe Geräteauswahl …");
  const serials = await resolveSerials(splitSerials(url.searchParams.get("serials")));
  const name = url.searchParams.get("name") ?? "app.apk";
  if (!/\.apk$/i.test(name)) throw new HttpError(400, "Bitte eine APK-Datei auswählen.");

  const bytes = await readBody(req);
  const tmp = join(tmpdir(), `adborbit-${randomUUID()}-${safeName(name)}`);
  await Bun.write(tmp, bytes);

  try {
    report(20, `Installiere „${name}“ auf ${serials.length} Gerät(en) …`);
    const raw = await runDevicesTracked(serials, ["install", "-r", tmp], { timeoutMs: 180000 }, 25, 92, `APK ${name} installieren`);
    const results = raw.map((r) => {
      const ok = r.ok && /\bSuccess\b/.test(r.stdout);
      const stdout = r.stdout.trim();
      const stderr = r.stderr.trim();
      return {
        ...stripBytes(r),
        ok,
        stdout,
        stderr,
        hint: hintFor({ ok, timedOut: r.timedOut, stdout, stderr }),
      };
    });
    report(95, `${results.filter((r) => r.ok).length}/${results.length} Installation(en) OK.`, results.every((r) => r.ok) ? "ok" : "error");
    return json({ results });
  } finally {
    await rm(tmp, { force: true });
  }
}

async function apiPush(req: Request, url: URL): Promise<Response> {
  report(8, "Prüfe Geräteauswahl …");
  const serials = await resolveSerials(splitSerials(url.searchParams.get("serials")));
  const remote = (url.searchParams.get("remote") ?? "").trim();
  const name = url.searchParams.get("name") ?? "datei";
  if (!remote.startsWith("/")) {
    throw new HttpError(400, "Bitte einen Zielpfad auf dem Gerät angeben (er beginnt mit /). ");
  }

  const bytes = await readBody(req);
  const tmp = join(tmpdir(), `adborbit-${randomUUID()}-${safeName(name)}`);
  await Bun.write(tmp, bytes);

  try {
    report(20, `Sende „${name}“ nach ${remote} auf ${serials.length} Gerät(en) …`);
    const results = await runDevicesTracked(serials, ["push", tmp, remote], { timeoutMs: 120000 }, 25, 92, `Push nach ${remote}`);
    report(95, `${results.filter((r) => r.ok).length}/${results.length} Push(s) OK.`, results.every((r) => r.ok) ? "ok" : "error");
    return json({ results: withHints(results) });
  } finally {
    await rm(tmp, { force: true });
  }
}

// ---------- API: wireless QR pairing ----------

/** Current pairing session plus the QR code image while the session is active. */
function pairResponse(): Response {
  const session = pairing.current();
  const svg = session && isPairActive(session) ? qrSvg(session.payload) : null;
  return json({ session, svg });
}

// ---------- API: export ----------

async function apiExport(body: unknown): Promise<Response> {
  report(10, "Prüfe Export-Daten …");
  const data = (body ?? {}) as { format?: unknown; entries?: unknown };
  const format = String(data.format ?? "");
  if (format !== "text" && format !== "json" && format !== "csv") {
    throw new HttpError(400, "Unbekanntes Export-Format.");
  }
  const entries = normalizeEntries(data.entries);
  if (entries.length === 0) throw new HttpError(400, "Noch keine Ergebnisse vorhanden.");

  report(35, `Erstelle ${format.toUpperCase()}-Datei mit ${entries.length} Einträgen …`);
  const exportedAt = new Date().toISOString();
  const content =
    format === "text" ? formatText(entries, exportedAt) : format === "json" ? formatJson(entries, exportedAt) : formatCsv(entries);
  const name = exportFilename(format);
  report(90, `Datei „${name}“ ist fertig.`, "ok");
  return new Response(content, {
    status: 200,
    headers: {
      "content-type": EXPORT_TYPES[format],
      "content-disposition": `attachment; filename="${name}"`,
      "x-export-filename": name,
      "cache-control": "no-store",
    },
  });
}

// ---------- Router ----------

async function route(req: Request, url: URL): Promise<Response> {
  const path = url.pathname;

  // MCP over HTTP (Streamable HTTP, JSON answers).
  if (path === "/mcp") {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Nur POST ist erlaubt." }), {
        status: 405,
        headers: { "content-type": "application/json; charset=utf-8", allow: "POST" },
      });
    }
    const body: unknown = await req.json().catch(() => undefined);
    const record = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    const method = typeof record?.method === "string" ? record.method : "";
    const params = typeof record?.params === "object" && record.params !== null ? (record.params as Record<string, unknown>) : null;
    noteMcpRequest(method, method === "tools/call" && typeof params?.name === "string" ? params.name : "");
    if (body === undefined || body === null) {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Ungültiges JSON." } }, 400);
    }
    const response = await mcp.handle(body);
    if (response === null) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (req.method === "GET") {
    if (path === "/" || path === "/index.html") return serveFile("index.html", "text/html; charset=utf-8");
    if (path === "/app.js") return serveFile("app.js", "text/javascript; charset=utf-8");
    if (path === "/shell-commands.js") return serveFile("shell-commands.js", "text/javascript; charset=utf-8");
    if (path === "/style.css") return serveFile("style.css", "text/css; charset=utf-8");
    if (path === "/orbit.svg") return serveFile("orbit.svg", "image/svg+xml; charset=utf-8");
    if (path === "/orbit-small.svg") return serveFile("orbit-small.svg", "image/svg+xml; charset=utf-8");
    if (path === "/manifest.webmanifest") return serveFile("manifest.webmanifest", "application/manifest+json; charset=utf-8");
    if (path.startsWith("/icons/")) {
      const iconFile = path.slice("/icons/".length);
      const iconType = ICON_TYPES[iconFile];
      if (iconType) return serveFile(`icons/${iconFile}`, iconType);
    }
    if (path === "/api/devices") return await apiDevices();
    if (path === "/api/packages") return await apiPackages((url.searchParams.get("serial") ?? "").trim());
    if (path === "/api/profiles") return await apiProfileList();
    if (path === "/api/pair/status") return pairResponse();
    if (path === "/api/emulators") return json(await emulators.info());
    if (path === "/api/mcp/status") return json(mcpStatus());
  }

  if (req.method === "POST") {
    if (path === "/api/action") {
      const body = await req.json().catch(() => null);
      if (body === null) throw new HttpError(400, "Ungültige Anfrage.");
      return await apiAction(body);
    }
    if (path === "/api/profiles") {
      const body = await req.json().catch(() => null);
      if (body === null) throw new HttpError(400, "Ungültige Anfrage.");
      return await apiProfileSave(body);
    }
    if (path === "/api/emulators/benchmark") {
      const body = await req.json().catch(() => null);
      if (body === null || typeof body !== "object") throw new HttpError(400, "Ungültige Anfrage.");
      const data = body as Record<string, unknown>;
      const result = await emulators.benchmark({ cores: data.cores, ramGB: data.ramGB, storageGB: data.storageGB, drive: data.drive });
      if (!result.ok) throw new HttpError(400, result.message);
      return json({ ...result.result, loadTests: await emulators.loadTestHistory() });
    }
    if (path === "/api/emulators/loadtest") {
      const body = await req.json().catch(() => null);
      if (body === null || typeof body !== "object") throw new HttpError(400, "Ungültige Anfrage.");
      const data = body as Record<string, unknown>;
      const name = String(data.name ?? "").trim();
      report(5, `Lasttest: Emulator „${name || "?"}“ …`);
      const result = await emulators.loadTest(name);
      report(result.ok ? 100 : 95, result.message, result.ok ? "ok" : "error");
      if (!result.ok) return json({ error: result.message, result }, 400);
      return json(result);
    }
    if (path.startsWith("/api/emulators/")) {
      const body = await req.json().catch(() => null);
      if (body === null || typeof body !== "object") throw new HttpError(400, "Ungültige Anfrage.");
      const data = body as Record<string, unknown>;
      const name = String(data.name ?? "").trim();
      const pkg = String(data.package ?? "").trim();
      const drive = typeof data.drive === "string" ? data.drive.trim() : "";
      const kind = path.slice("/api/emulators/".length);
      const titles: Record<string, string> = {
        tools: "Lade SDK-Werkzeuge (ca. 156 MB) …",
        "install-image": `Lade Systemabbild ${pkg} …`,
        create: `Erstelle Emulator „${name}“ …`,
        update: `Speichere Einstellungen für „${name}“ …`,
        start: `Starte Emulator „${name}“ …`,
        stop: `Stoppe Emulator „${name}“ …`,
        delete: `Lösche Emulator „${name}“ …`,
      };
      if (!(kind in titles)) throw new HttpError(404, "Nicht gefunden.");
      // System images report the real sdkmanager percent (starting near 0); tools report the download bytes.
      report(kind === "install-image" ? 1 : 5, titles[kind]);
      let result: ActionResult;
      switch (kind) {
        case "tools":
          result = await emulators.installTools();
          break;
        case "install-image":
          result = await emulators.installImage(pkg);
          break;
        case "create":
          result = await emulators.createAvd(name, pkg, drive || undefined, {
            cores: data.cores,
            ramGB: data.ramGB,
            storageGB: data.storageGB,
          });
          break;
        case "update":
          result = await emulators.updateAvdSpec(name, { cores: data.cores, ramGB: data.ramGB, storageGB: data.storageGB });
          break;
        case "start":
          result = await emulators.startAvd(name);
          break;
        case "stop":
          result = await emulators.stopAvd(name);
          break;
        default:
          result = await emulators.deleteAvd(name);
          break;
      }
      report(kind === "install-image" ? 100 : 95, result.message, result.ok ? "ok" : "error");
      return json(result.ok ? result : { error: result.message }, result.ok ? 200 : 400);
    }
    if (path === "/api/pair/start") {
      pairing.start();
      return pairResponse();
    }
    if (path === "/api/pair/cancel") {
      pairing.cancel();
      return pairResponse();
    }
    if (path === "/api/packages/upload") return await apiPackagesUpload(req, url);
    if (path === "/api/packages/reset") return await apiPackagesReset();
    if (path === "/api/install") return await apiInstall(req, url);
    if (path === "/api/push") return await apiPush(req, url);
    if (path === "/api/export") {
      const body = await req.json().catch(() => null);
      if (body === null) throw new HttpError(400, "Ungültige Anfrage.");
      return await apiExport(body);
    }
  }

  if (req.method === "DELETE" && path.startsWith("/api/profiles/")) {
    const id = decodeURIComponent(path.slice("/api/profiles/".length)).trim();
    if (!id) throw new HttpError(400, "Keine Profil-Kennung angegeben.");
    return await apiProfileDelete(id);
  }

  return json({ error: "Nicht gefunden." }, 404);
}

/** Every request with an X-AdbOrbit-Op header gets a progress tracker. The browser polls /api/progress for it. */
async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/api/progress") {
    const op = (url.searchParams.get("op") ?? "").trim();
    const since = Math.max(0, Math.trunc(Number(url.searchParams.get("since")) || 0));
    return json(progressHub.snapshot(op, since));
  }
  // Actions that were not started in the browser (e.g. by MCP) for the console.
  if (req.method === "GET" && url.pathname === "/api/progress/ops") {
    const origin = (url.searchParams.get("origin") ?? "").trim();
    return json({ ops: progressHub.list(origin) });
  }
  // Start a console block for work that is not an HTTP action, e.g. a wait step from MCP.
  if (req.method === "POST" && url.pathname === "/api/progress/start") {
    const body = await req.json().catch(() => null);
    const data = (body ?? {}) as { op?: unknown; title?: unknown; origin?: unknown; percent?: unknown; message?: unknown };
    const op = typeof data.op === "string" ? data.op.trim() : "";
    if (!op) return json({ error: "Keine Aktions-Kennung angegeben." }, 400);
    const tracker = progressHub.start(op, {
      title: typeof data.title === "string" ? data.title : "",
      origin: typeof data.origin === "string" ? data.origin : "",
    });
    const message = typeof data.message === "string" ? data.message : "";
    if (message) tracker.push(Number(data.percent) || 0, message, "step");
    return json({ ok: true });
  }
  // The caller sets the final state after it has seen the action results.
  if (req.method === "POST" && url.pathname === "/api/progress/finish") {
    const body = await req.json().catch(() => null);
    const data = (body ?? {}) as { op?: unknown; ok?: unknown; message?: unknown };
    const op = typeof data.op === "string" ? data.op.trim() : "";
    const tracker = op ? progressHub.get(op) : undefined;
    if (!tracker) return json({ error: "Kein Fortschritt gefunden." }, 404);
    tracker.markDone(data.ok === true, typeof data.message === "string" ? data.message : undefined);
    return json({ ok: true });
  }
  const opId = req.headers.get("x-adborbit-op")?.trim();
  if (!opId) return route(req, url);
  let title = (req.headers.get("x-adborbit-op-title") ?? "").trim();
  if (title) {
    try {
      title = decodeURIComponent(title);
    } catch {
      // Keep the raw text when the title is not encoded.
    }
  }
  const origin = (req.headers.get("x-adborbit-origin") ?? "").trim();
  if (origin === "mcp") {
    mcpState.lastActivityAt = Date.now();
    mcpState.actions++;
  }
  const tracker = progressHub.start(opId, { title, origin });
  return progressStorage.run(tracker, async () => {
    try {
      const res = await route(req, url);
      // The browser logs the final result itself, so no extra "Fertig." event is needed.
      if (!tracker.isDone) tracker.complete(res.ok);
      return res;
    } catch (err) {
      if (!tracker.isDone) tracker.complete(false);
      throw err;
    }
  });
}

if (import.meta.main) {
  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    async fetch(req) {
      try {
        return await handle(req);
      } catch (err) {
        if (err instanceof HttpError) return json({ error: err.message }, err.status);
        return json({ error: errorMessage(err) }, 500);
      }
    },
  });
  console.log(`AdbOrbit läuft auf http://${HOST}:${server.port}`);
  setInterval(() => {
    void pairing.poll().catch(() => {});
  }, 600);
}
