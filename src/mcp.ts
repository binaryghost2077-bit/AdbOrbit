/**
 * MCP server for AdbOrbit.
 * AI clients can steer all connected devices or single serials through the
 * AdbOrbit HTTP API. A sequence tool runs several steps in a row and checks
 * their results, so automated workflows stop on errors.
 *
 * Transports:
 * - stdio: `bun run src/mcp.ts` (for local AI clients)
 * - HTTP:  POST /mcp on the AdbOrbit server
 */
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const DEFAULT_BASE_URL = "http://127.0.0.1:8787";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "AdbOrbit", version: "0.1.0" };
const MCP_ORIGIN = "mcp";

type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface AdbOrbitMcpOptions {
  /** Base URL of the running AdbOrbit server. Default: ADBORBIT_URL or http://127.0.0.1:8787 */
  baseUrl?: string;
  /** Replacement for fetch (used by tests). */
  fetchImpl?: typeof fetch;
  /** Replacement for reading local files for uploads (used by tests). */
  readFile?: (path: string) => Promise<Uint8Array>;
  /** Replacement for writing exported files (used by tests). */
  writeFile?: (path: string, text: string) => Promise<void>;
}

type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

type ToolHandler = (client: AdbOrbitClient, args: Record<string, unknown>, options: AdbOrbitMcpOptions) => Promise<ToolResult>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resultsOf(data: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(data.results) ? data.results.filter(isRecord) : [];
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Parameter „${key}“ fehlt oder ist leer.`);
  }
  return value.trim();
}

function requirePackage(args: Record<string, unknown>, key = "pkg"): string {
  const pkg = requireString(args, key);
  if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/.test(pkg)) {
    throw new Error(`Parameter „${key}“ ist kein gültiger Paketname.`);
  }
  return pkg;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`Parameter „${key}“ muss ein Text sein.`);
  return value.trim() || undefined;
}

function intInRange(args: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Parameter „${key}“ muss zwischen ${min} und ${max} liegen.`);
  }
  return n;
}

/** One console block for an MCP action. The browser polls its progress. */
interface ConsoleOp {
  id: string;
  title: string;
  headers: Record<string, string>;
}

class AdbOrbitClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AdbOrbitMcpOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.ADBORBIT_URL?.trim() ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async send(
    path: string,
    init?: { method?: string; body?: BodyInit; contentType?: string },
    opHeaders?: Record<string, string>,
  ): Promise<Response> {
    const headers: Record<string, string> = { ...(opHeaders ?? {}) };
    if (init?.contentType) headers["content-type"] = init.contentType;
    try {
      return await this.fetchImpl(this.baseUrl + path, {
        method: init?.method,
        body: init?.body,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
      });
    } catch (err) {
      throw new Error(
        `AdbOrbit-Server ist nicht erreichbar unter ${this.baseUrl}. Bitte AdbOrbit starten (bun run start). (${errorText(err)})`,
      );
    }
  }

  private async request(
    path: string,
    init?: { method?: string; body?: BodyInit; contentType?: string },
    opHeaders?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const res = await this.send(path, init, opHeaders);
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = isRecord(data) && typeof data.error === "string" ? data.error : `AdbOrbit antwortet mit Fehler ${res.status}.`;
      throw new Error(message);
    }
    return isRecord(data) ? data : {};
  }

  getJson(path: string, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.request(path, undefined, headers);
  }

  postJson(path: string, body: unknown, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.request(path, { method: "POST", contentType: "application/json", body: JSON.stringify(body) }, headers);
  }

  deleteJson(path: string, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.request(path, { method: "DELETE" }, headers);
  }

  /** POST JSON and return the text answer, e.g. an exported file. */
  async postText(path: string, body: unknown, headers?: Record<string, string>): Promise<{ text: string; filename: string }> {
    const res = await this.send(path, { method: "POST", contentType: "application/json", body: JSON.stringify(body) }, headers);
    const text = await res.text();
    if (!res.ok) {
      let message = `AdbOrbit antwortet mit Fehler ${res.status}.`;
      try {
        const data: unknown = JSON.parse(text);
        if (isRecord(data) && typeof data.error === "string") message = data.error;
      } catch {
        // Keep the status message.
      }
      throw new Error(message);
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="([^"]+)"/.exec(disposition);
    return { text, filename: res.headers.get("x-export-filename") || match?.[1] || "adborbit-ergebnisse.txt" };
  }

  postBytes(path: string, bytes: Uint8Array, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.request(path, { method: "POST", contentType: "application/octet-stream", body: bytes as unknown as BodyInit }, headers);
  }

  /** Start a console block for an MCP action. */
  newOp(title: string): ConsoleOp {
    const id = `mcp-${crypto.randomUUID()}`;
    return {
      id,
      title,
      headers: { "x-adborbit-op": id, "x-adborbit-op-title": encodeURIComponent(title), "x-adborbit-origin": MCP_ORIGIN },
    };
  }

  /** Start a console block for a step without an HTTP action, e.g. a wait step. */
  async startOp(op: ConsoleOp, message: string): Promise<void> {
    try {
      await this.postJson("/api/progress/start", {
        op: op.id,
        title: op.title,
        origin: MCP_ORIGIN,
        percent: 0,
        message,
      });
    } catch {
      // Without the console endpoint the MCP action still works.
    }
  }

  /** Set the final state of the console block. The browser view is optional for the tool result. */
  async finishOp(op: ConsoleOp, ok: boolean, message: string): Promise<void> {
    try {
      await this.postJson("/api/progress/finish", { op: op.id, ok, message });
    } catch {
      // Without the console endpoint the MCP action still works.
    }
  }

  /** Run a request and finish its console block. The console view is optional for the tool result. */
  async track<T>(op: ConsoleOp, request: () => Promise<T>, outcome: (data: T) => { ok: boolean; message: string }): Promise<T> {
    try {
      const data = await request();
      const { ok, message } = outcome(data);
      await this.finishOp(op, ok, message);
      return data;
    } catch (err) {
      await this.finishOp(op, false, errorText(err));
      throw err;
    }
  }

  /** Run an action request and return its device results. */
  async runTracked(
    op: ConsoleOp,
    label: string,
    request: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>[]> {
    const data = await this.track(op, request, (result) => {
      const results = resultsOf(result);
      const okCount = results.filter((r) => r.ok === true).length;
      const failed = results.length - okCount;
      return {
        ok: results.length > 0 && failed === 0,
        message: `${label}: ${okCount}/${results.length} OK${failed ? `, ${failed} Fehler` : ""}`,
      };
    });
    return resultsOf(data);
  }
}

/** Turn the target parameter into a list of serials. "all" (or no value) means every connected device. */
async function resolveTargets(client: AdbOrbitClient, input: unknown): Promise<string[]> {
  if (input === undefined || input === null || input === "all") {
    const data = await client.getJson("/api/devices");
    const devices = Array.isArray(data.devices) ? data.devices.filter(isRecord) : [];
    const serials = devices.filter((d) => d.state === "device").map((d) => String(d.serial));
    if (serials.length === 0) throw new Error("Keine verbundenen Geräte gefunden.");
    return serials;
  }
  if (Array.isArray(input)) {
    const serials = input.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean);
    if (serials.length === 0) throw new Error("Die Geräteliste ist leer. Nenne Seriennummern oder „all“.");
    return serials;
  }
  throw new Error("Parameter „serials“ muss eine Liste von Seriennummern oder „all“ sein.");
}

/** Short text for a wait step: "350 ms", "1 s", "1,5 s". */
function formatWait(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  const text = Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1).replace(".", ",");
  return `${text} s`;
}

const PACKAGE_OP_LABELS: Record<string, string> = { disable: "Deaktivieren", enable: "Aktivieren", uninstall: "Deinstallieren" };
const REBOOT_LABELS: Record<string, string> = { system: "Neustart", recovery: "Recovery", download: "Download-Modus", bootloader: "Bootloader" };

/** Console title of one action, like the labels in the browser console. */
function actionLabel(action: string, params: Record<string, unknown>): string {
  switch (action) {
    case "shell":
      return `Shell: ${String(params.command ?? "")}`;
    case "package":
      return `Paket ${PACKAGE_OP_LABELS[String(params.op ?? "")] ?? String(params.op ?? "")}: ${String(params.pkg ?? "")}`;
    case "info":
      return "Info lesen";
    case "reboot":
      return `Neustart: ${REBOOT_LABELS[String(params.mode ?? "system")] ?? String(params.mode ?? "system")}`;
    case "logcat":
      return `Logcat (${Math.min(5000, Math.max(1, Math.trunc(Number(params.lines) || 200)))} Zeilen)`;
    case "pull":
      return `Pull: ${String(params.remote ?? "")}`;
    case "screenshot":
      return "Screenshot";
    case "tcpip":
      return `Wireless-ADB TCP-Modus, Port ${Math.trunc(Number(params.port) || 5555)}`;
    case "connect":
      return `Wireless-ADB Verbinden: ${String(params.address ?? "")}`;
    case "disconnect":
      return `Wireless-ADB Trennen: ${String(params.address ?? "")}`;
    case "scrcpy-start":
      return "scrcpy starten";
    case "scrcpy-stop":
      return "scrcpy beenden";
    case "scrcpy-start-all":
      return "scrcpy starten (alle Geräte)";
    case "scrcpy-stop-all":
      return "scrcpy beenden (alle)";
    case "profile":
      return `Profil ${params.mode === "uninstall" ? "deinstallieren" : "deaktivieren"}: ${String(params.id ?? "")}`;
    default:
      return action;
  }
}

/** Run one device action, show it in the browser console and return its results. */
async function performAction(
  client: AdbOrbitClient,
  action: string,
  serials: string[],
  params: Record<string, unknown>,
  titlePrefix = "MCP: ",
): Promise<Record<string, unknown>[]> {
  const label = actionLabel(action, params);
  const op = client.newOp(titlePrefix + label);
  return client.runTracked(op, label, () => client.postJson("/api/action", { action, serials, params }, op.headers));
}

/** Run one shell command per device with its own console title. */
async function runShellCommand(
  client: AdbOrbitClient,
  label: string,
  command: string,
  serials: string[],
): Promise<Record<string, unknown>[]> {
  const op = client.newOp(`MCP: ${label}`);
  return client.runTracked(op, label, () => client.postJson("/api/action", { action: "shell", serials, params: { command } }, op.headers));
}

/** Remove big inline image data from a device result for compact text output. */
function compactResult(result: Record<string, unknown>): Record<string, unknown> {
  const { dataUrl, ...rest } = result;
  if (dataUrl === undefined) return rest;
  return { ...rest, hasImage: typeof dataUrl === "string" && dataUrl.length > 0 };
}

function textResult(payload: unknown, isError = false): ToolResult {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

// ---------- tools ----------

const serialsSchema = {
  description: "Geräte: Liste von Seriennummern oder „all“ für alle verbundenen Geräte. Standard: „all“.",
  oneOf: [
    { type: "array", items: { type: "string" }, minItems: 1 },
    { type: "string", enum: ["all"] },
  ],
};

const tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [
  {
    name: "list_devices",
    description: "Listet alle Geräte mit Status, Modell, Android-Version und Akku.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "device_info",
    description: "Liest Geräteinfo: Modell, Android, CSC, Build, Seriennummer, IMEI, FRP- und Sperrstatus. Nur lesen.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "shell",
    description: "Führt einen ADB-Shell-Befehl auf den gewählten Geräten gleichzeitig aus.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Der Shell-Befehl, z. B. „getprop ro.product.model“." },
        serials: serialsSchema,
      },
      required: ["command"],
    },
  },
  {
    name: "list_packages",
    description:
      "Zeigt die Pakete aus der Paketliste (packages.txt) mit Status installiert/deaktiviert. Optional mit Filter. Für alle installierten Pakete auf dem Gerät: shell mit „pm list packages“.",
    inputSchema: {
      type: "object",
      properties: {
        serials: serialsSchema,
        filter: { type: "string", description: "Nur Pakete, deren Name diesen Text enthält." },
      },
    },
  },
  {
    name: "package_action",
    description: "Deaktiviert, aktiviert oder deinstalliert ein Paket auf den gewählten Geräten.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["disable", "enable", "uninstall"] },
        pkg: { type: "string", description: "Paketname, z. B. com.beispiel.app" },
        serials: serialsSchema,
      },
      required: ["op", "pkg"],
    },
  },
  {
    name: "app_start",
    description:
      "Startet eine App auf den gewählten Geräten. AdbOrbit ermittelt die Start-Aktivität und startet sie mit „am start -W“.",
    inputSchema: {
      type: "object",
      properties: {
        pkg: { type: "string", description: "Paketname, z. B. com.beispiel.app" },
        serials: serialsSchema,
      },
      required: ["pkg"],
    },
  },
  {
    name: "app_stop",
    description: "Beendet eine App auf den gewählten Geräten (am force-stop).",
    inputSchema: {
      type: "object",
      properties: {
        pkg: { type: "string", description: "Paketname, z. B. com.beispiel.app" },
        serials: serialsSchema,
      },
      required: ["pkg"],
    },
  },
  {
    name: "app_clear_data",
    description: "Löscht alle Daten einer App auf den gewählten Geräten (pm clear). Das ist nicht umkehrbar.",
    inputSchema: {
      type: "object",
      properties: {
        pkg: { type: "string", description: "Paketname, z. B. com.beispiel.app" },
        serials: serialsSchema,
      },
      required: ["pkg"],
    },
  },
  {
    name: "app_details",
    description: "Liest Paketdetails einer App (Version, Pfad, Berechtigungen, Installer) mit „dumpsys package“. Nur lesen.",
    inputSchema: {
      type: "object",
      properties: {
        pkg: { type: "string", description: "Paketname, z. B. com.beispiel.app" },
        serials: serialsSchema,
      },
      required: ["pkg"],
    },
  },
  {
    name: "install_apk",
    description: "Installiert eine APK-Datei vom Computer auf den gewählten Geräten.",
    inputSchema: {
      type: "object",
      properties: {
        localPath: { type: "string", description: "Pfad der APK-Datei auf dem Computer." },
        serials: serialsSchema,
      },
      required: ["localPath"],
    },
  },
  {
    name: "push_file",
    description: "Kopiert eine Datei vom Computer auf die gewählten Geräte.",
    inputSchema: {
      type: "object",
      properties: {
        localPath: { type: "string", description: "Pfad der Datei auf dem Computer." },
        remotePath: { type: "string", description: "Zielpfad auf dem Gerät. Standard: /sdcard/Download/<Dateiname>" },
        serials: serialsSchema,
      },
      required: ["localPath"],
    },
  },
  {
    name: "pull_file",
    description: "Holt eine Datei von den gewählten Geräten in den downloads-Ordner auf dem Computer.",
    inputSchema: {
      type: "object",
      properties: {
        remotePath: { type: "string", description: "Pfad der Datei auf dem Gerät, z. B. /sdcard/Download/datei.txt" },
        serials: serialsSchema,
      },
      required: ["remotePath"],
    },
  },
  {
    name: "screenshot",
    description: "Nimmt auf den gewählten Geräten einen Screenshot auf und liefert das PNG-Bild zurück.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "logcat",
    description: "Liest die letzten Zeilen des Logcat von den gewählten Geräten.",
    inputSchema: {
      type: "object",
      properties: {
        lines: { type: "integer", minimum: 1, maximum: 5000, description: "Anzahl der Zeilen. Standard: 200." },
        serials: serialsSchema,
      },
    },
  },
  {
    name: "battery_info",
    description: "Liest den Akkustand und den Ladestatus der gewählten Geräte (dumpsys battery). Nur lesen.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "storage_info",
    description: "Zeigt belegten und freien Speicher der gewählten Geräte (df -h /data /sdcard). Nur lesen.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "process_list",
    description: "Listet die laufenden Prozesse der gewählten Geräte (ps -A). Nur lesen.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "network_info",
    description: "Zeigt IP-Adressen der Netzwerkschnittstellen und den WLAN-Status der gewählten Geräte. Nur lesen.",
    inputSchema: { type: "object", properties: { serials: serialsSchema } },
  },
  {
    name: "reboot",
    description: "Startet die gewählten Geräte in einem Modus neu.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["system", "recovery", "download", "bootloader"], description: "Standard: system." },
        serials: serialsSchema,
      },
    },
  },
  {
    name: "wireless_adb",
    description: "Steuert Wireless-ADB: TCP-Modus (tcpip) für Geräte, Verbinden (connect) oder Trennen (disconnect) mit Adresse.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["tcpip", "connect", "disconnect"] },
        address: { type: "string", description: "IP:Port, nötig für connect und disconnect." },
        port: { type: "integer", minimum: 1, maximum: 65535, description: "Port für tcpip. Standard: 5555." },
        serials: serialsSchema,
      },
      required: ["action"],
    },
  },
  {
    name: "scrcpy",
    description:
      "Steuert die Bildschirmspiegelung mit scrcpy: start (gewählte Geräte), stop (gewählte Geräte), start_all (alle verbundenen Geräte), stop_all (alle Fenster, die AdbOrbit gestartet hat) oder list (laufende Fenster).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "stop", "start_all", "stop_all", "list"] },
        serials: serialsSchema,
      },
      required: ["action"],
    },
  },
  {
    name: "emulators",
    description:
      "Verwaltet Android-Emulatoren (AVDs) auf diesem Computer: list, create (name und package), start, stop, delete, install_tools (SDK-Werkzeuge laden) oder install_image (Systemabbild laden, package). Downloads können mehrere Minuten dauern.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "start", "stop", "delete", "install_tools", "install_image"] },
        name: { type: "string", description: "Name des Emulators (AVD), nötig für create, start, stop und delete." },
        package: {
          type: "string",
          description: "Systemabbild, z. B. „system-images;android-15;google_apis;x86_64“. Nötig für create und install_image.",
        },
        drive: { type: "string", description: "Laufwerk für create, z. B. „D:“. Standard: automatisch." },
      },
      required: ["action"],
    },
  },
  {
    name: "profiles",
    description:
      "Verwaltet Paketprofile: list, save (name und packages), delete (id) oder apply (id, mode disable oder uninstall, auf den gewählten Geräten).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "save", "delete", "apply"] },
        id: { type: "string", description: "Profil-Kennung, nötig für delete und apply." },
        name: { type: "string", description: "Profilname, nötig für save." },
        packages: { type: "array", items: { type: "string" }, description: "Paketnamen für save." },
        mode: { type: "string", enum: ["disable", "uninstall"], description: "Modus für apply." },
        serials: serialsSchema,
      },
      required: ["action"],
    },
  },
  {
    name: "export_results",
    description: "Exportiert Ergebnisse als Text-, JSON- oder CSV-Datei. Speichert die Datei im Ordner downloads/exports und gibt Inhalt und Pfad zurück.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["text", "json", "csv"], description: "Standard: text." },
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string" },
              at: { type: "string", description: "Zeitpunkt, z. B. ISO-Text." },
              results: { type: "array", items: { type: "object" } },
            },
            required: ["action", "results"],
          },
          description: "Ergebnisse: {action, at, results:[{serial, ok, exitCode, durationMs, timedOut, stdout, stderr}]}.",
        },
      },
      required: ["entries"],
    },
  },
  {
    name: "wireless_pair",
    description:
      "Wireless-ADB per QR-Code (Android 11+): start erzeugt QR-Code und Kopplungsdaten, status liest den Stand, cancel bricht ab. Der QR-Code wird auf der Seite „Wireless-ADB“ im Browser angezeigt und mit dem Handy gescannt; das Koppeln und Verbinden läuft dann automatisch.",
    inputSchema: {
      type: "object",
      properties: { action: { type: "string", enum: ["start", "status", "cancel"] } },
      required: ["action"],
    },
  },
  {
    name: "run_sequence",
    description:
      "Führt einen automatischen Ablauf aus mehreren Schritten nacheinander aus und stoppt bei einem Fehler. " +
      "Schritte: {action:'shell', params:{command}}, {action:'package', params:{op, pkg}}, {action:'info'}, " +
      "{action:'pull', params:{remote}}, {action:'logcat', params:{lines}}, {action:'reboot', params:{mode}}, " +
      "{action:'screenshot'}, {action:'tcpip', params:{port}}, {action:'connect', params:{address}}, " +
      "{action:'disconnect', params:{address}}, {action:'wait', params:{ms}}. " +
      "Jeder Schritt kann eigene serials, continueOnError und expect {exitCode, stdoutIncludes, stdoutNotIncludes} setzen. " +
      "Erwartungen werden pro Gerät geprüft; ein verfehltes expect macht den Schritt zum Fehler.",
    inputSchema: {
      type: "object",
      properties: {
        serials: serialsSchema,
        stopOnError: { type: "boolean", description: "Bei einem Fehler stoppen. Standard: true." },
        delayBetweenStepsMs: { type: "integer", minimum: 0, maximum: 60000, description: "Pause zwischen den Schritten. Standard: 0." },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["shell", "package", "info", "reboot", "logcat", "pull", "screenshot", "tcpip", "connect", "disconnect", "wait"],
              },
              params: { type: "object", description: "Parameter der Aktion, z. B. {command: 'echo hallo'} für shell." },
              serials: serialsSchema,
              continueOnError: { type: "boolean", description: "Trotz Fehler mit dem nächsten Schritt weiter machen." },
              expect: {
                type: "object",
                properties: {
                  exitCode: { type: "integer", description: "Erwarteter Exit-Code je Gerät." },
                  stdoutIncludes: { type: "string", description: "Dieser Text muss in der Ausgabe vorkommen." },
                  stdoutNotIncludes: { type: "string", description: "Dieser Text darf nicht in der Ausgabe vorkommen." },
                },
              },
            },
            required: ["action"],
          },
        },
      },
      required: ["steps"],
    },
  },
];

/** Info for the MCP page: server data, protocol versions and tools with descriptions. */
export function mcpOverview() {
  return {
    server: SERVER_INFO,
    protocolVersions: PROTOCOL_VERSIONS,
    tools: tools.map((t) => ({ name: t.name, description: t.description })),
  };
}

const handlers: Record<string, ToolHandler> = {
  list_devices: async (client) => {
    const data = await client.getJson("/api/devices");
    return textResult({ devices: data.devices ?? [], adb: data.adb, packagesFile: data.packagesFile });
  },

  device_info: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "info", serials, {});
    return textResult({ results: results.map(compactResult) });
  },

  shell: async (client, args) => {
    const command = requireString(args, "command");
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "shell", serials, { command });
    return textResult({ command, results: results.map(compactResult) });
  },

  list_packages: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const filter = optionalString(args, "filter")?.toLowerCase() ?? "";
    const devices: Record<string, unknown>[] = [];
    for (const serial of serials) {
      const op = client.newOp(`MCP: Pakete laden: ${serial}`);
      const data = await client.track(
        op,
        () => client.getJson(`/api/packages?serial=${encodeURIComponent(serial)}`, op.headers),
        (result) => ({ ok: true, message: `Pakete geladen: ${String(result.installedCount ?? 0)} Pakete auf ${serial}.` }),
      );
      const known = Array.isArray(data.known) ? data.known.filter(isRecord) : [];
      const packages = known
        .filter((p) => !filter || String(p.name).toLowerCase().includes(filter))
        .map((p) => ({ name: p.name, installed: p.installed === true, disabled: p.disabled === true }));
      devices.push({
        serial,
        packagesFile: data.packagesFile,
        installedCount: data.installedCount,
        knownTotal: data.knownTotal,
        listed: packages.length,
        packages,
      });
    }
    return textResult({ devices });
  },

  package_action: async (client, args) => {
    const op = requireString(args, "op");
    if (!["disable", "enable", "uninstall"].includes(op)) throw new Error("Parameter „op“ muss disable, enable oder uninstall sein.");
    const pkg = requireString(args, "pkg");
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "package", serials, { op, pkg });
    return textResult({ op, pkg, results: results.map(compactResult) });
  },

  app_start: async (client, args) => {
    const pkg = requirePackage(args);
    const serials = await resolveTargets(client, args.serials);
    const command =
      `activity=$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${pkg} | tail -n 1); ` +
      `case "$activity" in */*) am start -W -n "$activity" ;; *) echo "Keine Start-Aktivität für ${pkg} gefunden." >&2; exit 1 ;; esac`;
    const results = await runShellCommand(client, `App starten: ${pkg}`, command, serials);
    const checked = results.map((r) => {
      const stdout = typeof r.stdout === "string" ? r.stdout : "";
      if (r.ok && !/\bError\b|does not exist/i.test(stdout)) return r;
      const stderr = typeof r.stderr === "string" && r.stderr ? r.stderr : stdout || "App konnte nicht gestartet werden.";
      return { ...r, ok: false, stderr };
    });
    return textResult({ pkg, results: checked.map(compactResult) });
  },

  app_stop: async (client, args) => {
    const pkg = requirePackage(args);
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, `App beenden: ${pkg}`, `am force-stop ${pkg}`, serials);
    return textResult({ pkg, results: results.map(compactResult) });
  },

  app_clear_data: async (client, args) => {
    const pkg = requirePackage(args);
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, `App-Daten löschen: ${pkg}`, `pm clear ${pkg}`, serials);
    const checked = results.map((r) => {
      const stdout = typeof r.stdout === "string" ? r.stdout : "";
      if (r.ok && /\bSuccess\b/i.test(stdout)) return r;
      const stderr = typeof r.stderr === "string" && r.stderr ? r.stderr : stdout || "App-Daten konnten nicht gelöscht werden.";
      return { ...r, ok: false, stderr };
    });
    return textResult({ pkg, results: checked.map(compactResult) });
  },

  app_details: async (client, args) => {
    const pkg = requirePackage(args);
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, `App-Details: ${pkg}`, `dumpsys package ${pkg}`, serials);
    const checked = results.map((r) => {
      const stdout = typeof r.stdout === "string" ? r.stdout : "";
      if (r.ok && stdout.trim() !== "" && !/Unable to find package/i.test(stdout)) return r;
      const stderr = typeof r.stderr === "string" && r.stderr ? r.stderr : `Paket „${pkg}“ wurde nicht gefunden.`;
      return { ...r, ok: false, stderr };
    });
    return textResult({ pkg, results: checked.map(compactResult) });
  },

  install_apk: async (client, args, options) => {
    const localPath = requireString(args, "localPath");
    const name = basename(localPath);
    if (!/\.apk$/i.test(name)) throw new Error("Die Datei muss auf .apk enden.");
    const serials = await resolveTargets(client, args.serials);
    const bytes = await readLocalFile(localPath, options);
    const path = `/api/install?serials=${encodeURIComponent(serials.join(","))}&name=${encodeURIComponent(name)}`;
    const label = `APK installieren: ${name}`;
    const op = client.newOp(`MCP: ${label}`);
    const results = await client.runTracked(op, label, () => client.postBytes(path, bytes, op.headers));
    return textResult({ name, results: results.map(compactResult) });
  },

  push_file: async (client, args, options) => {
    const localPath = requireString(args, "localPath");
    const name = basename(localPath);
    let remote = optionalString(args, "remotePath") ?? `/sdcard/Download/${name}`;
    if (!remote.startsWith("/")) throw new Error("Parameter „remotePath“ muss mit / beginnen.");
    if (remote.endsWith("/")) remote += name;
    const serials = await resolveTargets(client, args.serials);
    const bytes = await readLocalFile(localPath, options);
    const path = `/api/push?serials=${encodeURIComponent(serials.join(","))}&remote=${encodeURIComponent(remote)}&name=${encodeURIComponent(name)}`;
    const label = `Push: ${name} → ${remote}`;
    const op = client.newOp(`MCP: ${label}`);
    const results = await client.runTracked(op, label, () => client.postBytes(path, bytes, op.headers));
    return textResult({ name, remote, results: results.map(compactResult) });
  },

  pull_file: async (client, args) => {
    const remote = requireString(args, "remotePath");
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "pull", serials, { remote });
    return textResult({ remote, results: results.map(compactResult) });
  },

  screenshot: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "screenshot", serials, {});
    const content: ToolContent[] = [{ type: "text", text: JSON.stringify({ results: results.map(compactResult) }, null, 2) }];
    const prefix = "data:image/png;base64,";
    for (const r of results) {
      if (typeof r.dataUrl === "string" && r.dataUrl.startsWith(prefix)) {
        content.push({ type: "image", data: r.dataUrl.slice(prefix.length), mimeType: "image/png" });
      }
    }
    return { content };
  },

  logcat: async (client, args) => {
    const lines = intInRange(args, "lines", 1, 5000, 200);
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "logcat", serials, { lines });
    return textResult({ lines, results: results.map(compactResult) });
  },

  battery_info: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, "Batterie lesen", "dumpsys battery", serials);
    return textResult({ results: results.map(compactResult) });
  },

  storage_info: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, "Speicher lesen", "df -h /data /sdcard", serials);
    return textResult({ results: results.map(compactResult) });
  },

  process_list: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(client, "Prozesse lesen", "ps -A", serials);
    return textResult({ results: results.map(compactResult) });
  },

  network_info: async (client, args) => {
    const serials = await resolveTargets(client, args.serials);
    const results = await runShellCommand(
      client,
      "Netzwerk lesen",
      `ip -f inet addr show; echo "--- WLAN ---"; cmd wifi status 2>&1 || true`,
      serials,
    );
    return textResult({ results: results.map(compactResult) });
  },

  reboot: async (client, args) => {
    const mode = optionalString(args, "mode") ?? "system";
    if (!["system", "recovery", "download", "bootloader"].includes(mode)) {
      throw new Error("Parameter „mode“ muss system, recovery, download oder bootloader sein.");
    }
    const serials = await resolveTargets(client, args.serials);
    const results = await performAction(client, "reboot", serials, { mode });
    return textResult({ mode, results: results.map(compactResult) });
  },

  wireless_adb: async (client, args) => {
    const action = requireString(args, "action");
    if (action === "tcpip") {
      const port = intInRange(args, "port", 1, 65535, 5555);
      const serials = await resolveTargets(client, args.serials);
      const results = await performAction(client, "tcpip", serials, { port });
      return textResult({ port, results: results.map(compactResult) });
    }
    if (action === "connect" || action === "disconnect") {
      const address = requireString(args, "address");
      const results = await performAction(client, action, [], { address });
      return textResult({ address, results: results.map(compactResult) });
    }
    throw new Error("Parameter „action“ muss tcpip, connect oder disconnect sein.");
  },

  scrcpy: async (client, args) => {
    const action = requireString(args, "action");
    if (action === "list") {
      const op = client.newOp("MCP: scrcpy Fenster auflisten");
      const data = await client.track(
        op,
        () => client.getJson("/api/devices", op.headers),
        (result) => {
          const windows = Array.isArray(result.scrcpy) ? result.scrcpy : [];
          return { ok: true, message: `${windows.length} scrcpy-Fenster laufen.` };
        },
      );
      return textResult({ windows: Array.isArray(data.scrcpy) ? data.scrcpy : [] });
    }
    if (action === "start_all" || action === "stop_all") {
      const results = await performAction(client, action === "start_all" ? "scrcpy-start-all" : "scrcpy-stop-all", [], {});
      return textResult({ action, results: results.map(compactResult) });
    }
    if (action === "start" || action === "stop") {
      const serials = await resolveTargets(client, args.serials);
      const results = await performAction(client, action === "start" ? "scrcpy-start" : "scrcpy-stop", serials, {});
      return textResult({ action, results: results.map(compactResult) });
    }
    throw new Error("Parameter „action“ muss start, stop, start_all, stop_all oder list sein.");
  },

  emulators: async (client, args) => {
    const action = requireString(args, "action");
    if (action === "list") {
      const op = client.newOp("MCP: Emulatoren auflisten");
      const data = await client.track(
        op,
        () => client.getJson("/api/emulators", op.headers),
        (result) => ({
          ok: true,
          message: `Emulatorliste geladen: ${Array.isArray(result.avds) ? result.avds.length : 0} AVD(s).`,
        }),
      );
      return textResult(data);
    }
    const kinds: Record<string, string> = {
      create: "create",
      start: "start",
      stop: "stop",
      delete: "delete",
      install_tools: "tools",
      install_image: "install-image",
    };
    const kind = kinds[action];
    if (!kind) throw new Error("Parameter „action“ muss list, create, start, stop, delete, install_tools oder install_image sein.");
    const needsName = action === "create" || action === "start" || action === "stop" || action === "delete";
    const name = needsName ? requireString(args, "name") : optionalString(args, "name");
    const pkg = action === "create" || action === "install_image" ? requireString(args, "package") : undefined;
    const drive = action === "create" ? optionalString(args, "drive") : undefined;
    const titles: Record<string, string> = {
      create: `Emulator erstellen: ${name}`,
      start: `Emulator starten: ${name}`,
      stop: `Emulator stoppen: ${name}`,
      delete: `Emulator löschen: ${name}`,
      install_tools: "Emulator: SDK-Werkzeuge laden",
      install_image: `Emulator: Systemabbild laden: ${pkg}`,
    };
    const title = titles[action];
    const op = client.newOp(`MCP: ${title}`);
    const body = action === "create" ? { name, package: pkg, drive: drive ?? "" } : action === "install_image" ? { package: pkg } : { name };
    const data = await client.track(
      op,
      () => client.postJson(`/api/emulators/${kind}`, body, op.headers),
      (result) => ({ ok: result.ok !== false, message: typeof result.message === "string" ? result.message : title }),
    );
    return textResult({ action, ...data });
  },

  profiles: async (client, args) => {
    const action = requireString(args, "action");
    if (action === "list") {
      const data = await client.getJson("/api/profiles");
      return textResult(data);
    }
    if (action === "save") {
      const name = requireString(args, "name");
      const packages = Array.isArray(args.packages)
        ? args.packages.filter((p): p is string => typeof p === "string" && p.trim() !== "").map((p) => p.trim())
        : [];
      if (packages.length === 0) throw new Error("Parameter „packages“ muss mindestens einen Paketnamen enthalten.");
      const op = client.newOp(`MCP: Profil speichern: ${name}`);
      const data = await client.track(
        op,
        () => client.postJson("/api/profiles", { name, packages }, op.headers),
        (result) => ({ ok: true, message: `Profil „${name}“ ${result.replaced === true ? "aktualisiert" : "gespeichert"}.` }),
      );
      return textResult({ profile: data.profile ?? null, replaced: data.replaced === true });
    }
    if (action === "delete") {
      const id = requireString(args, "id");
      const op = client.newOp(`MCP: Profil löschen: ${id}`);
      const data = await client.track(
        op,
        () => client.deleteJson(`/api/profiles/${encodeURIComponent(id)}`, op.headers),
        () => ({ ok: true, message: "Profil gelöscht." }),
      );
      return textResult({ profiles: data.profiles ?? [] });
    }
    if (action === "apply") {
      const id = requireString(args, "id");
      const mode = requireString(args, "mode");
      if (mode !== "disable" && mode !== "uninstall") throw new Error("Parameter „mode“ muss disable oder uninstall sein.");
      const serials = await resolveTargets(client, args.serials);
      const results = await performAction(client, "profile", serials, { id, mode });
      return textResult({ id, mode, results: results.map(compactResult) });
    }
    throw new Error("Parameter „action“ muss list, save, delete oder apply sein.");
  },

  export_results: async (client, args, options) => {
    const format = optionalString(args, "format") ?? "text";
    if (!["text", "json", "csv"].includes(format)) throw new Error("Parameter „format“ muss text, json oder csv sein.");
    if (!Array.isArray(args.entries)) throw new Error("Parameter „entries“ muss eine Liste sein.");
    const op = client.newOp(`MCP: Export: ${format.toUpperCase()}`);
    const result = await client.track(
      op,
      () => client.postText("/api/export", { format, entries: args.entries }, op.headers),
      (data) => ({ ok: true, message: `Datei „${data.filename}“ erstellt.` }),
    );
    const filename = basename(result.filename);
    const dir = join(import.meta.dir, "..", "downloads", "exports");
    const savedPath = join(dir, filename);
    if (options.writeFile) {
      await options.writeFile(savedPath, result.text);
    } else {
      await mkdir(dir, { recursive: true });
      await Bun.write(savedPath, result.text);
    }
    return textResult({ format, filename, savedPath, bytes: result.text.length, content: result.text });
  },

  wireless_pair: async (client, args) => {
    const action = requireString(args, "action");
    if (action === "status") {
      const data = await client.getJson("/api/pair/status");
      return textResult({ session: data.session ?? null });
    }
    if (action === "start" || action === "cancel") {
      const title = action === "start" ? "Wireless-ADB QR-Kopplung starten" : "Wireless-ADB QR-Kopplung abbrechen";
      const op = client.newOp(`MCP: ${title}`);
      const data = await client.track(
        op,
        () => client.postJson(`/api/pair/${action}`, {}, op.headers),
        (result) => {
          const session = isRecord(result.session) ? result.session : null;
          const message =
            session && typeof session.message === "string"
              ? session.message
              : action === "start"
                ? "QR-Code erstellt."
                : "Kopplung abgebrochen.";
          return { ok: true, message };
        },
      );
      const session = isRecord(data.session) ? data.session : null;
      if (action === "start") {
        return textResult({
          session,
          note: "Der QR-Code wird auf der Seite „Wireless-ADB“ im Browser angezeigt. Scanne ihn dort mit dem Handy; AdbOrbit koppelt und verbindet dann selbst.",
        });
      }
      return textResult({ session });
    }
    throw new Error("Parameter „action“ muss start, status oder cancel sein.");
  },

  run_sequence: async (client, args) => {
    const rawSteps = args.steps;
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) throw new Error("Parameter „steps“ muss eine nicht-leere Liste sein.");
    if (rawSteps.length > 50) throw new Error("Ein Ablauf darf höchstens 50 Schritte haben.");
    const stopOnError = args.stopOnError !== false;
    const pauseMs = intInRange(args, "delayBetweenStepsMs", 0, 60000, 0);
    const stepActions = ["shell", "package", "info", "reboot", "logcat", "pull", "screenshot", "tcpip"];
    const sequenceResults: Record<string, unknown>[] = [];
    let ok = true;
    let stoppedAt: number | null = null;

    for (let i = 0; i < rawSteps.length; i++) {
      const raw = rawSteps[i];
      if (!isRecord(raw)) throw new Error(`Schritt ${i + 1} muss ein Objekt sein.`);
      const action = requireString(raw, "action");
      const params = isRecord(raw.params) ? raw.params : {};
      const serialsInput = raw.serials !== undefined ? raw.serials : args.serials;

      const prefix = `MCP-Ablauf ${i + 1}/${rawSteps.length}: `;
      if (action === "wait") {
        const ms = intInRange(params, "ms", 0, 300000, 0);
        const label = `Warten ${formatWait(ms)}`;
        const op = client.newOp(prefix + label);
        await client.startOp(op, `Warte ${formatWait(ms)} …`);
        await Bun.sleep(ms);
        await client.finishOp(op, true, `${label} beendet.`);
        sequenceResults.push({ step: i + 1, action, ok: true, waitedMs: ms });
      } else {
        let results: Record<string, unknown>[];
        if (action === "connect" || action === "disconnect") {
          const address = requireString(params, "address");
          results = await performAction(client, action, [], { address }, prefix);
        } else {
          if (!stepActions.includes(action)) throw new Error(`Schritt ${i + 1}: Unbekannte Aktion „${action}“.`);
          const targetList = await resolveTargets(client, serialsInput);
          results = await performAction(client, action, targetList, params, prefix);
        }
        const cleaned = results.map((r) => checkExpectations(compactResult(r), raw.expect));
        const stepOk = cleaned.length > 0 && cleaned.every((r) => r.ok === true);
        sequenceResults.push({ step: i + 1, action, ok: stepOk, results: cleaned });
        if (!stepOk) {
          ok = false;
          const mayContinue = raw.continueOnError === true || !stopOnError;
          if (!mayContinue) {
            stoppedAt = i + 1;
            break;
          }
        }
      }
      if (pauseMs > 0 && i < rawSteps.length - 1) await Bun.sleep(pauseMs);
    }

    const executed = sequenceResults.length;
    return textResult(
      { ok, executedSteps: executed, skippedSteps: rawSteps.length - executed, stoppedAt, steps: sequenceResults },
      !ok,
    );
  },
};

/** Check expect rules on one device result. A failed rule turns the result into an error. */
function checkExpectations(result: Record<string, unknown>, rawExpect: unknown): Record<string, unknown> {
  if (!isRecord(rawExpect)) return result;
  const problems: string[] = [];
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  if (rawExpect.exitCode !== undefined && Number(rawExpect.exitCode) !== result.exitCode) {
    problems.push(`Exit-Code ${String(result.exitCode)} statt ${String(rawExpect.exitCode)}`);
  }
  if (typeof rawExpect.stdoutIncludes === "string" && !stdout.includes(rawExpect.stdoutIncludes)) {
    problems.push(`Ausgabe enthält „${rawExpect.stdoutIncludes}“ nicht`);
  }
  if (typeof rawExpect.stdoutNotIncludes === "string" && stdout.includes(rawExpect.stdoutNotIncludes)) {
    problems.push(`Ausgabe enthält „${rawExpect.stdoutNotIncludes}“`);
  }
  if (problems.length === 0) return result;
  const text = problems.map((p) => `Erwartung nicht erfüllt: ${p}`).join("\n");
  const stderr = typeof result.stderr === "string" && result.stderr ? `${result.stderr}\n${text}` : text;
  return { ...result, ok: false, stderr, expectationErrors: problems };
}

async function readLocalFile(path: string, options: AdbOrbitMcpOptions): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (options.readFile) {
    bytes = await options.readFile(path);
  } else {
    const file = Bun.file(path);
    if (!(await file.exists())) throw new Error(`Datei nicht gefunden: ${path}`);
    bytes = new Uint8Array(await file.arrayBuffer());
  }
  if (bytes.byteLength === 0) throw new Error(`Die Datei ist leer: ${path}`);
  return bytes;
}

// ---------- JSON-RPC handling ----------

function jsonRpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export interface McpServer {
  handle(message: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
}

export function createMcpServer(options: AdbOrbitMcpOptions = {}): McpServer {
  const client = new AdbOrbitClient(options);

  async function handleOne(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isRecord(message) || typeof message.method !== "string") {
      const id = isRecord(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
      return jsonRpcError(id, -32600, "Ungültige Anfrage.");
    }
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    const id: JsonRpcId = hasId ? (message.id as string | number) : null;
    const params = isRecord(message.params) ? message.params : {};

    if (!hasId) {
      // Notifications need no answer.
      return null;
    }

    switch (message.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
            instructions:
              "AdbOrbit steuert Android-Geräte per ADB. Wähle Geräte mit „serials“ (Liste von Seriennummern oder „all“) " +
              "oder nutze run_sequence für automatische Abläufe mit Erwartungsprüfungen.",
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools } };
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const handler = handlers[name];
        if (!handler) return jsonRpcError(id, -32602, `Unbekanntes Werkzeug: ${name || "(leer)"}`);
        const args = isRecord(params.arguments) ? params.arguments : {};
        try {
          const result = await handler(client, args, options);
          return { jsonrpc: "2.0", id, result };
        } catch (err) {
          return { jsonrpc: "2.0", id, result: textResult(errorText(err), true) };
        }
      }
      default:
        return jsonRpcError(id, -32601, `Methode nicht gefunden: ${message.method}`);
    }
  }

  return {
    async handle(message: unknown) {
      if (Array.isArray(message)) {
        const responses: JsonRpcResponse[] = [];
        for (const item of message) {
          const response = await handleOne(item);
          if (response) responses.push(response);
        }
        return responses.length > 0 ? responses : null;
      }
      return handleOne(message);
    },
  };
}

// ---------- stdio transport ----------

if (import.meta.main) {
  const mcp = createMcpServer();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let pending = 0;
  let closed = false;
  // Wait for running requests before exit when stdin closes.
  const exitWhenDone = () => {
    if (closed && pending === 0) process.exit(0);
  };
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    pending++;
    void (async () => {
      try {
        let message: unknown;
        try {
          message = JSON.parse(text);
        } catch {
          process.stdout.write(JSON.stringify(jsonRpcError(null, -32700, "Ungültiges JSON.")) + "\n");
          return;
        }
        const response = await mcp.handle(message);
        if (response) process.stdout.write(JSON.stringify(response) + "\n");
      } catch (err) {
        process.stdout.write(JSON.stringify(jsonRpcError(null, -32603, errorText(err))) + "\n");
      } finally {
        pending--;
        exitWhenDone();
      }
    })();
  });
  rl.on("close", () => {
    closed = true;
    exitWhenDone();
  });
}
