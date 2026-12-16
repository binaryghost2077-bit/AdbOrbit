import { join } from "node:path";
import { cpus, freemem, homedir, tmpdir, totalmem } from "node:os";
import { existsSync, statfsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { listDevices, runOnDevice, type Device } from "./adb";
import { report } from "./progress";
import { addLoadTest, defaultLoadTestsFile, loadLoadTests, type SavedLoadTest } from "./loadtests";

/**
 * Android emulators (AVDs): list, create, start, stop and delete them.
 * Uses the Android SDK tools: emulator, avdmanager and sdkmanager.
 * Missing SDK command-line tools can be downloaded from Google.
 */

export const CMDLINE_TOOLS_URL = "https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip";
export const CMDLINE_TOOLS_SHA256 = "90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a";

export interface ExecResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
}

export interface ExecOptions {
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
  /** Do not capture stdout/stderr through pipes. Use this when the program starts a long-running child
   *  that could inherit the pipes: pipes would stay open and block the result until the child ends. */
  ignoreOutput?: boolean;
  /** Called for each stdout/stderr chunk as soon as it arrives. */
  onOutput?: (chunk: string) => void;
}

export type Exec = (argv: string[], opts?: ExecOptions) => Promise<ExecResult>;

export interface SystemImage {
  package: string;
  api: string;
  tag: string;
  abi: string;
  label: string;
  installed: boolean;
}

export interface AvdInfo {
  name: string;
  /** Folder of the AVD (config.ini and user data). */
  path: string;
  target: string;
  package: string | null;
  label: string;
  /** Processor cores (threads) for this emulator (hw.cpu.ncore). */
  cores: number;
  /** RAM in GB for this emulator (hw.ramSize). */
  ramGB: number;
  /** Data partition size in GB for this emulator (disk.dataPartition.size). */
  storageGB: number;
  running: boolean;
  serial: string | null;
  /** The emulator is still booting: started, but not yet ready ("device") in adb. */
  starting: boolean;
  /** State that adb reports for a booting emulator (for example "offline"), or null if adb does not list it yet. */
  adbState: string | null;
  /** Time (ms since 1970) when AdbOrbit started this emulator, or null if AdbOrbit did not start it. */
  startedAt: number | null;
}

export interface AvdSpec {
  cores: number;
  ramGB: number;
  storageGB: number;
}

export const DEFAULT_AVD_SPEC: AvdSpec = { cores: 4, ramGB: 4, storageGB: 6 };
export const AVD_SPEC_LIMITS = {
  cores: { min: 1, max: 16 },
  ramGB: { min: 1, max: 64 },
  storageGB: { min: 6, max: 256 },
} as const;

/** Validate cores, RAM and storage for one emulator. Missing fields use the matching base value. */
export function validateAvdSpec(
  input: Partial<Record<keyof AvdSpec, unknown>>,
  base: AvdSpec = DEFAULT_AVD_SPEC,
): { ok: true; spec: AvdSpec } | { ok: false; message: string } {
  const fields: Array<{ key: keyof AvdSpec; label: string }> = [
    { key: "cores", label: "Kerne (Threads)" },
    { key: "ramGB", label: "RAM (GB)" },
    { key: "storageGB", label: "Speicher (GB)" },
  ];
  const spec = { ...base };
  for (const { key, label } of fields) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
    const { min, max } = AVD_SPEC_LIMITS[key];
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, message: `${label} muss eine ganze Zahl sein.` };
    }
    if (value < min || value > max) {
      return { ok: false, message: `${label} muss zwischen ${min} und ${max} liegen.` };
    }
    spec[key] = value;
  }
  return { ok: true, spec };
}

export interface HostResources {
  cores: number;
  totalRamGB: number;
  freeRamGB: number;
}

export interface BenchmarkResult {
  host: HostResources;
  spec: AvdSpec;
  reservedCores: number;
  usableCores: number;
  reservedRamGB: number;
  usableRamGB: number;
  drive: string | null;
  diskFreeGB: number | null;
  diskPerEmulatorGB: number;
  byCpu: number;
  byRam: number;
  byDisk: number | null;
  maxEmulators: number;
  bottleneck: "cpu" | "ram" | "storage" | "balanced";
  configured: number;
  running: number;
  configuredPlan?: ConfiguredPlan;
}

export interface ConfiguredPlanItem {
  name: string;
  cores: number;
  ramGB: number;
  storageGB: number;
  drive: string | null;
  diskFreeGB: number | null;
  diskNeedGB: number;
  running: boolean;
  starting: boolean;
  selected: boolean;
  reason: string | null;
}

export interface ConfiguredPlan {
  selected: string[];
  items: ConfiguredPlanItem[];
  totalCores: number;
  totalRamGB: number;
  totalStorageGB: number;
}

export interface LoadProbeSample {
  /** Cumulative idle CPU time in ms (sum over all logical processors). */
  idleMs: number;
  /** Cumulative total CPU time in ms (sum over all logical processors). */
  totalMs: number;
  freeRamGB: number;
}

export interface LoadTestTiming {
  bootTimeoutMs: number;
  pollMs: number;
  settleMs: number;
  baselineMs: number;
  sampleMs: number;
  measureMs: number;
}

export const DEFAULT_LOAD_TEST_TIMING: LoadTestTiming = {
  bootTimeoutMs: 180_000,
  pollMs: 2500,
  settleMs: 1500,
  baselineMs: 1000,
  sampleMs: 1000,
  measureMs: 6000,
};

export interface LoadTestResult {
  ok: boolean;
  message: string;
  name: string;
  serial: string | null;
  bootMs: number | null;
  measureMs: number;
  baselineCpuPercent: number;
  loadCpuPercent: number;
  cpuImpactPercent: number;
  baselineFreeRamGB: number;
  loadFreeRamGB: number;
  ramUsedGB: number;
  stopped: boolean;
  stopMessage: string;
  finishedAt: string | null;
  spec: AvdSpec;
}

export function cpuPercentBetween(a: LoadProbeSample, b: LoadProbeSample): number {
  const total = b.totalMs - a.totalMs;
  const idle = b.idleMs - a.idleMs;
  if (total <= 0) return 0;
  const busy = Math.min(100, Math.max(0, (1 - idle / total) * 100));
  return Math.round(busy * 10) / 10;
}

function budgetFor(host: HostResources) {
  const reservedCores = host.cores >= 4 ? 2 : host.cores >= 2 ? 1 : 0;
  const usableCores = Math.max(0, host.cores - reservedCores);
  const reservedRamGB = Math.round(Math.min(8, Math.max(4, host.totalRamGB * 0.25)) * 10) / 10;
  const usableRamGB = Math.max(0, Math.round((host.totalRamGB - reservedRamGB) * 10) / 10);
  return { reservedCores, usableCores, reservedRamGB, usableRamGB };
}

/** Pick the largest group of configured emulators that fits on CPU and RAM. The AVDs themselves are not changed. */
export function planConfiguredEmulators(
  avds: Array<Pick<AvdInfo, "name" | "cores" | "ramGB" | "storageGB" | "path" | "running" | "starting">>,
  host: HostResources,
  drives: AvdDrive[],
): ConfiguredPlan {
  const { usableCores, usableRamGB } = budgetFor(host);
  const candidates = avds.map((avd) => {
    const root = avd.path ? driveRootOf(avd.path) : "";
    const drive = drives.find((d) => driveKey(d.root) === driveKey(root));
    const diskFreeGB = drive?.freeGB ?? null;
    const diskNeedGB = Math.round(Math.max(AVD_DATA_MAX_GB, avd.storageGB) * AVD_SPACE_FACTOR * 10) / 10;
    const diskOk = diskFreeGB === null || diskFreeGB >= diskNeedGB;
    return {
      name: avd.name,
      cores: avd.cores,
      ramGB: avd.ramGB,
      storageGB: avd.storageGB,
      drive: drive?.label ?? null,
      diskFreeGB,
      diskNeedGB,
      running: avd.running,
      starting: avd.starting,
      diskOk,
    };
  });
  const feasible = candidates.filter((c) => c.diskOk && c.cores <= usableCores && c.ramGB <= usableRamGB);
  // Take the emulators with the smallest share of the available CPU and RAM first.
  const sorted = [...feasible].sort(
    (a, b) =>
      a.cores / Math.max(1, usableCores) + a.ramGB / Math.max(1, usableRamGB) -
      (b.cores / Math.max(1, usableCores) + b.ramGB / Math.max(1, usableRamGB)),
  );
  const chosen: typeof feasible = [];
  let totalCores = 0;
  let totalRamGB = 0;
  for (const c of sorted) {
    if (totalCores + c.cores > usableCores || totalRamGB + c.ramGB > usableRamGB) continue;
    chosen.push(c);
    totalCores += c.cores;
    totalRamGB += c.ramGB;
  }
  const selected = new Set(chosen.map((c) => c.name));
  const items: ConfiguredPlanItem[] = candidates.map((c) => {
    const isSelected = selected.has(c.name);
    let reason: string | null = null;
    if (!isSelected) {
      if (!c.diskOk) {
        reason = `Zu wenig Speicherplatz auf Laufwerk ${c.drive ?? "?"} – ${c.diskFreeGB?.toFixed(1) ?? "?"} GB frei, nötig sind ca. ${c.diskNeedGB} GB.`;
      } else if (chosen.length === 0) {
        reason = "CPU oder RAM reicht nicht einmal für diesen Emulator allein.";
      } else {
        const cpu = totalCores + c.cores > usableCores;
        const ram = totalRamGB + c.ramGB > usableRamGB;
        reason = cpu && ram
          ? "Neben der empfohlenen Gruppe reichen CPU und RAM nicht."
          : cpu
            ? "Neben der empfohlenen Gruppe reicht die CPU nicht."
            : "Neben der empfohlenen Gruppe reicht der RAM nicht.";
      }
    }
    return {
      name: c.name,
      cores: c.cores,
      ramGB: c.ramGB,
      storageGB: c.storageGB,
      drive: c.drive,
      diskFreeGB: c.diskFreeGB,
      diskNeedGB: c.diskNeedGB,
      running: c.running,
      starting: c.starting,
      selected: isSelected,
      reason,
    };
  });
  return {
    selected: chosen.map((c) => c.name),
    items,
    totalCores,
    totalRamGB: Math.round(totalRamGB * 10) / 10,
    totalStorageGB: Math.round(chosen.reduce((sum, c) => sum + c.storageGB, 0) * 10) / 10,
  };
}

/** Estimate how many emulators can run at the same time on this computer. */
export function estimateEmulatorCount(
  host: HostResources,
  spec: AvdSpec,
  diskFreeGB: number | null,
  drive: string | null,
  inventory: { configured: number; running: number },
): BenchmarkResult {
  const { reservedCores, usableCores, reservedRamGB, usableRamGB } = budgetFor(host);
  const diskPerEmulatorGB = Math.max(AVD_MIN_FREE_GB, Math.round((spec.storageGB * AVD_SPACE_FACTOR + AVD_CREATE_RESERVE_GB) * 10) / 10);
  const byCpu = Math.floor(usableCores / spec.cores);
  const byRam = Math.floor(usableRamGB / spec.ramGB);
  const byDisk = diskFreeGB === null ? null : Math.floor(diskFreeGB / diskPerEmulatorGB);
  const counts = [byCpu, byRam, ...(byDisk === null ? [] : [byDisk])];
  const maxEmulators = Math.max(0, Math.min(...counts));
  const limitKeys: Array<BenchmarkResult["bottleneck"]> = ["cpu", "ram", ...(byDisk === null ? [] : (["storage"] as Array<BenchmarkResult["bottleneck"]>))];
  const minCount = Math.min(...counts);
  const limiting = limitKeys.filter((_, i) => counts[i] === minCount);
  const bottleneck: BenchmarkResult["bottleneck"] = limiting.length === 1 ? limiting[0] : "balanced";
  return {
    host,
    spec,
    reservedCores,
    usableCores,
    reservedRamGB,
    usableRamGB,
    drive,
    diskFreeGB: diskFreeGB === null ? null : Math.round(diskFreeGB * 10) / 10,
    diskPerEmulatorGB,
    byCpu,
    byRam,
    byDisk,
    maxEmulators,
    bottleneck,
    configured: inventory.configured,
    running: inventory.running,
  };
}

function readHostResources(): HostResources {
  const memory = totalmem();
  return {
    cores: cpus().length,
    totalRamGB: Math.round((memory / 1024 ** 3) * 10) / 10,
    freeRamGB: Math.round((freemem() / 1024 ** 3) * 10) / 10,
  };
}

function defaultLoadProbe(): LoadProbeSample {
  let idleMs = 0;
  let totalMs = 0;
  for (const cpu of cpus()) {
    const t = cpu.times;
    idleMs += t.idle;
    totalMs += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return {
    idleMs,
    totalMs,
    freeRamGB: Math.round((freemem() / 1024 ** 3) * 100) / 100,
  };
}

export interface AvdDrive {
  /** Drive root, for example "D:\\". */
  root: string;
  /** Short name for the UI, for example "D:". */
  label: string;
  /** Free space in GB, or null if unknown. */
  freeGB: number | null;
}

export interface EmulatorInfo {
  sdk: { root: string; exists: boolean; emulator: boolean; tools: boolean; java: string | null };
  avds: AvdInfo[];
  images: SystemImage[];
  imagesNote: string | null;
  drives: AvdDrive[];
  /** Free space (GB) that a new emulator needs on its drive. */
  minFreeGB: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

type Env = Record<string, string | undefined>;

const ANDROID_NAMES: Record<number, string> = {
  21: "5.0",
  22: "5.1",
  23: "6.0",
  24: "7.0",
  25: "7.1",
  26: "8.0",
  27: "8.1",
  28: "9",
  29: "10",
  30: "11",
  31: "12",
  32: "12L",
  33: "13",
  34: "14",
  35: "15",
  36: "16",
  37: "17",
};

const TAG_NAMES: Record<string, string> = {
  default: "AOSP",
  google_apis: "Google APIs",
  google_apis_playstore: "Google Play",
  aosp_atd: "AOSP ATD (leicht)",
  google_atd: "Google APIs ATD (leicht)",
};

const IMAGE_ABI = "x86_64";

/** "Android 15" for android-35, "Android 17" for android-37.0. */
export function androidVersionName(api: string): string {
  const m = /^android-(\d+)/.exec(api);
  const level = m ? Number(m[1]) : NaN;
  const name = ANDROID_NAMES[level];
  return name ? `Android ${name}` : `API ${Number.isFinite(level) ? level : api}`;
}

export function imageLabel(api: string, tag: string, abi: string): string {
  const tagName = TAG_NAMES[tag] ?? tag ?? "Unbekannt";
  return `${androidVersionName(api)} · ${tagName} · ${abi}`;
}

/** Read one system image package name like "system-images;android-35;google_apis;x86_64". */
export function parseImagePackage(pkg: string, installed: boolean): SystemImage | null {
  const m = /^system-images;([^;]+);([^;]+);([^;]+)$/.exec(pkg.trim());
  if (!m) return null;
  const [, api, tag, abi] = m;
  if (abi !== IMAGE_ABI) return null;
  if (!/^android-\d+(?:\.\d+)?$/.test(api)) return null;
  if (!(tag in TAG_NAMES)) return null;
  return { package: pkg.trim(), api, tag, abi, label: imageLabel(api, tag, abi), installed };
}

/** Read `sdkmanager --list` output: package names of the installed and the available section. */
export function parseSdkmanagerList(text: string): { installed: string[]; available: string[] } {
  const installed: string[] = [];
  const available: string[] = [];
  let section: "none" | "installed" | "available" = "none";
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === "Installed packages:") {
      section = "installed";
      continue;
    }
    if (line === "Available Packages:") {
      section = "available";
      continue;
    }
    if (section === "none" || !line.includes("|")) continue;
    const pkg = line.split("|")[0].trim();
    if (!pkg.startsWith("system-images;")) continue;
    if (section === "installed") installed.push(pkg);
    else available.push(pkg);
  }
  return { installed, available };
}

/** Merge installed and available images into one list: installed first, then newest Android version first. */
export function mergeImages(installed: string[], available: string[]): SystemImage[] {
  const installedSet = new Set(installed);
  const seen = new Set<string>();
  const images: SystemImage[] = [];
  for (const pkg of [...installed, ...available]) {
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    const img = parseImagePackage(pkg, installedSet.has(pkg));
    if (img) images.push(img);
  }
  const apiNumber = (img: SystemImage) => Number(/\d+/.exec(img.api)?.[0] ?? 0);
  const tagOrder = ["google_apis_playstore", "google_apis", "google_atd", "default", "aosp_atd"];
  return images.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    if (apiNumber(a) !== apiNumber(b)) return apiNumber(b) - apiNumber(a);
    return tagOrder.indexOf(a.tag) - tagOrder.indexOf(b.tag);
  });
}

/** First value of a config.ini key, or null if the key is not set. */
function configValue(configText: string, key: string): string | null {
  const escaped = key.replace(/\./g, "\\.");
  const m = new RegExp(`^\\s*${escaped}\\s*=\\s*(.*?)\\s*$`, "im").exec(configText);
  return m ? m[1] : null;
}

/** Read the important fields from an AVD config.ini. */
export function parseAvdConfig(name: string, configText: string, serial: string | null, path = ""): AvdInfo {
  const segs = (configValue(configText, "image.sysdir.1") ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  const si = segs.indexOf("system-images");
  const pkg = si >= 0 && segs.length >= si + 4 ? ["system-images", segs[si + 1], segs[si + 2], segs[si + 3]].join(";") : null;
  const target = configValue(configText, "target") || (pkg ? pkg.split(";")[1] : "");
  const parsed = pkg ? parseImagePackage(pkg, true) : null;
  const label = parsed
    ? parsed.label
    : imageLabel(target, configValue(configText, "tag.id") ?? "", configValue(configText, "abi.type") ?? "");
  return {
    name,
    path,
    target,
    package: pkg,
    label,
    cores: parseCpuCores(configText) ?? DEFAULT_AVD_SPEC.cores,
    ramGB: parseRamGB(configText) ?? DEFAULT_AVD_SPEC.ramGB,
    storageGB: parseDataPartitionGB(configText) ?? DEFAULT_AVD_SPEC.storageGB,
    running: serial !== null,
    serial,
    starting: false,
    adbState: null,
    startedAt: null,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function stripProgress(text: string): string {
  return text
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
}

function tail(text: string, max = 400): string {
  const clean = stripProgress(text);
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

export interface SdkmanagerProgress {
  percent: number;
  label: string;
}

/** Read one sdkmanager progress line, for example "[=====     ] 35% Downloading platform-35_r02.zip...". */
export function parseSdkmanagerProgressLine(line: string): SdkmanagerProgress | null {
  const m = /\[\s*=*\s*\]\s*(\d{1,3})%\s*(.*)$/.exec(line);
  if (!m) return null;
  const percent = Math.max(0, Math.min(100, Math.trunc(Number(m[1]))));
  const label = m[2].replace(/\s+/g, " ").trim();
  return { percent, label };
}

/** Turn sdkmanager output into progress updates. Handles \r updates, \r\n and chunks that end mid-line. */
export class SdkmanagerProgressParser {
  private buffer = "";

  feed(chunk: string): SdkmanagerProgress[] {
    this.buffer += chunk;
    const lines = this.buffer.split(/[\r\n]/);
    this.buffer = lines.pop() ?? "";
    const out: SdkmanagerProgress[] = [];
    for (const line of lines) {
      const hit = parseSdkmanagerProgressLine(line);
      if (hit) out.push(hit);
    }
    return out;
  }

  flush(): SdkmanagerProgress[] {
    const line = this.buffer;
    this.buffer = "";
    const hit = line ? parseSdkmanagerProgressLine(line) : null;
    return hit ? [hit] : [];
  }
}

/** Short German text for the progress label that sdkmanager prints. */
export function sdkmanagerProgressText(label: string): string {
  const clean = label.replace(/\s+/g, " ").trim();
  if (/^Downloading\b/i.test(clean)) {
    const name = clean.replace(/^Downloading\s+/i, "").replace(/\.{3}$/, "").trim();
    return name ? `Lade ${name} …` : "Lade Paket …";
  }
  if (/^Unzipping\b/i.test(clean)) return "Entpacke Dateien …";
  if (/^Installing\s+/i.test(clean)) return `Installiere ${clean.replace(/^Installing\s+/i, "")} …`;
  if (/^(Loading|Fetch remote|Computing)/i.test(clean)) return "Bereite Download vor …";
  return clean || "Arbeite …";
}

export function findSdk(env: Env = process.env): string {
  const custom = env.ADBORBIT_SDK_ROOT?.trim() || env.ANDROID_HOME?.trim() || env.ANDROID_SDK_ROOT?.trim();
  if (custom) return custom;
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(env.USERPROFILE?.trim() || homedir(), "AppData", "Local");
    return join(local, "Android", "Sdk");
  }
  return join(env.HOME?.trim() || homedir(), "Android", "Sdk");
}

/** A Java 17 or newer is needed for sdkmanager and avdmanager. Android Studio brings one. */
export function findJavaHome(env: Env = process.env): string | null {
  const exe = process.platform === "win32" ? "java.exe" : "java";
  const candidates = [env.JAVA_HOME?.trim(), env.ADBORBIT_JAVA_HOME?.trim()];
  if (process.platform === "win32") {
    const pf = env.ProgramFiles?.trim() || "C:\\Program Files";
    candidates.push(join(pf, "Android", "Android Studio", "jbr"), join(pf, "Android", "Android Studio", "jre"));
  }
  for (const c of candidates) {
    if (c && existsSync(join(c, "bin", exe))) return c;
  }
  return null;
}

export function avdHome(env: Env = process.env): string {
  const custom = env.ANDROID_AVD_HOME?.trim();
  return custom || join(env.USERPROFILE?.trim() || env.HOME?.trim() || homedir(), ".android", "avd");
}

export const defaultExec: Exec = async (argv, opts = {}) => {
  let proc;
  try {
    proc = Bun.spawn(argv, {
      stdin: opts.stdin !== undefined ? "pipe" : "ignore",
      stdout: opts.ignoreOutput ? "ignore" : "pipe",
      stderr: opts.ignoreOutput ? "ignore" : "pipe",
      env: { ...process.env, ...(opts.env ?? {}) },
    });
  } catch (err) {
    return { ok: false, exitCode: null, output: `Programm konnte nicht gestartet werden: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (opts.stdin !== undefined && proc.stdin) {
    try {
      proc.stdin.write(opts.stdin);
      proc.stdin.end();
    } catch {
      // The program may have ended already.
    }
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Already ended.
    }
  }, opts.timeoutMs ?? 60000);
  if (opts.ignoreOutput) {
    const code = await proc.exited;
    clearTimeout(timer);
    return { ok: !timedOut && code === 0, exitCode: code ?? null, output: timedOut ? "Zeitüberschreitung" : "" };
  }
  const outParts: string[] = [];
  const errParts: string[] = [];
  const notify = (text: string) => {
    if (!text || !opts.onOutput) return;
    try {
      opts.onOutput(text);
    } catch {
      // Progress reporting must never break the command itself.
    }
  };
  const readStream = async (stream: ReadableStream<Uint8Array> | null | undefined, parts: string[]) => {
    if (!stream) return;
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        const text = decoder.decode(value, { stream: true });
        parts.push(text);
        notify(text);
      }
    } finally {
      reader.releaseLock();
    }
    const rest = decoder.decode();
    if (rest) {
      parts.push(rest);
      notify(rest);
    }
  };
  const [, , code] = await Promise.all([
    readStream(proc.stdout as ReadableStream<Uint8Array> | null, outParts),
    readStream(proc.stderr as ReadableStream<Uint8Array> | null, errParts),
    proc.exited,
  ]);
  clearTimeout(timer);
  const output = `${outParts.join("")}\n${errParts.join("")}`;
  return { ok: !timedOut && code === 0, exitCode: code ?? null, output: timedOut ? `${output}\nZeitüberschreitung` : output };
};

export interface EmulatorManagerOptions {
  env?: Env;
  exec?: Exec;
  devices?: () => Promise<Device[]>;
  adbOn?: (serial: string, args: string[]) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  now?: () => number;
  fetchImpl?: (url: string) => Promise<Response>;
  freeSpace?: (dir: string) => number | null;
  drives?: () => AvdDrive[];
  pidAlive?: (pid: number) => boolean;
  hostResources?: () => HostResources;
  loadProbe?: () => LoadProbeSample;
  loadTiming?: Partial<LoadTestTiming>;
  loadTestsFile?: string;
}

function defaultPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === "EPERM";
  }
}

export const AVD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

export const AVD_DATA_MAX_GB = 6;
/** The emulator needs 120 % of the data partition size on disk. */
export const AVD_SPACE_FACTOR = 1.2;
/** Extra disk space for the system image copy and temp files when creating an emulator. */
export const AVD_CREATE_RESERVE_GB = 1.8;
/** Free space (GB) needed to create an emulator: 7.2 GB for the data partition plus about 1.8 GB reserve. */
export const AVD_MIN_FREE_GB = 9;

function parseSizeGB(raw: string | null, defaultUnit: "G" | "M" | "B"): number | null {
  if (raw === null) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([GM])?B?$/i.exec(raw.trim());
  if (!m) return null;
  const value = Number(m[1]);
  const unit = m[2]?.toUpperCase() ?? defaultUnit;
  const gb = unit === "G" ? value : unit === "M" ? value / 1024 : value / 1024 ** 3;
  return gb > 0 ? Math.round(gb * 100) / 100 : null;
}

/** Processor cores (threads) from hw.cpu.ncore, or null if not set. */
export function parseCpuCores(configText: string): number | null {
  const raw = configValue(configText, "hw.cpu.ncore");
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 64 ? value : null;
}

/** RAM in GB from hw.ramSize ("2G", "4096M" or a number in MB), or null if not set. */
export function parseRamGB(configText: string): number | null {
  return parseSizeGB(configValue(configText, "hw.ramSize"), "M");
}

/**
 * Pick the data partition size (GB) for a new AVD.
 * The emulator always uses at least 6 GB for the data partition (smaller values are ignored) and needs 1.2 times
 * that size on disk. With less than AVD_MIN_FREE_GB free the emulator cannot start, so creation is refused.
 */
export function chooseDataPartitionGB(freeGB: number): number | null {
  return freeGB >= AVD_MIN_FREE_GB ? AVD_DATA_MAX_GB : null;
}

/** Data partition size in GB from an AVD config.ini (for example "6G" or a byte count), or null if not set. */
export function parseDataPartitionGB(configText: string): number | null {
  return parseSizeGB(configValue(configText, "disk.dataPartition.size"), "B");
}

/** Turn the emulator start log into a short German error message. */
export function explainEmulatorStartError(output: string): string {
  const space = /Not enough space to create userdata partition\.\s*Available:\s*([\d.]+)\s*MB at (.+?),\s*need\s*([\d.]+)\s*MB/i.exec(output);
  if (space) {
    const avail = Number(space[1]) / 1024;
    const need = Number(space[3]) / 1024;
    const drive = /^([A-Za-z]:)/.exec(space[2].trim())?.[1];
    return `Auf ${drive ?? "dem Laufwerk"} ist zu wenig frei: frei sind ${avail.toFixed(1)} GB, der Emulator braucht ${need.toFixed(1)} GB. Schaffe Platz oder verkleinere die Datenpartition des Emulators.`;
  }
  const fatal = [...stripProgress(output).split("\n")].reverse().find((l) => /^(FATAL|ERROR)\b/.test(l));
  if (fatal) return `Der Emulator meldet: ${fatal.replace(/^(FATAL|ERROR)\s*\|\s*/, "")}`;
  return tail(output, 300);
}

/** Free space in GB on the drive that holds the given folder. */
export function freeSpaceGB(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3;
  } catch {
    return null;
  }
}

/** Drive root for a path: "C:\\" on Windows, "/" on other systems. */
export function driveRootOf(path: string): string {
  const m = /^([A-Za-z]):/.exec(path.trim());
  return m ? `${m[1].toUpperCase()}:\\` : "/";
}

/** Key to compare drive roots and paths: drive letter on Windows, the folder path otherwise. */
function driveKey(root: string): string {
  const text = root.trim();
  const m = /^([A-Za-z]):[\\/]?$/.exec(text);
  if (m) return `${m[1].toLowerCase()}:`;
  return text.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase() || "/";
}

/** All drives (Windows C: to Z:) with their free space. */
export function listDrives(freeSpace: (dir: string) => number | null = freeSpaceGB): AvdDrive[] {
  if (process.platform !== "win32") {
    return [{ root: "/", label: "/", freeGB: freeSpace("/") }];
  }
  const drives: AvdDrive[] = [];
  for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
    const root = `${letter}:\\`;
    const free = freeSpace(root);
    if (free !== null) drives.push({ root, label: `${letter}:`, freeGB: free });
  }
  return drives;
}

export class EmulatorManager {
  private readonly env: Env;
  private readonly exec: Exec;
  private readonly devices: () => Promise<Device[]>;
  private readonly adbOn: EmulatorManagerOptions["adbOn"] & ((serial: string, args: string[]) => Promise<{ ok: boolean; stdout: string; stderr: string }>);
  private readonly now: () => number;
  private readonly fetchImpl: (url: string) => Promise<Response>;
  private readonly freeSpace: (dir: string) => number | null;
  private readonly drives: () => AvdDrive[];
  private readonly pidAlive: (pid: number) => boolean;
  private readonly hostResources: () => HostResources;
  private readonly loadProbe: () => LoadProbeSample;
  private readonly loadTiming: LoadTestTiming;
  private readonly loadTestsFile: string;
  /** AVDs started by AdbOrbit that are not yet ready in adb: process id and start time. */
  private readonly starting = new Map<string, { pid: number; at: number }>();
  private listCache: { at: number; installed: string[]; available: string[] } | null = null;
  private toolsInstall: Promise<ActionResult> | null = null;

  constructor(opts: EmulatorManagerOptions = {}) {
    this.env = opts.env ?? process.env;
    this.exec = opts.exec ?? defaultExec;
    this.devices = opts.devices ?? (() => listDevices({ timeoutMs: 8000 }));
    this.adbOn =
      opts.adbOn ??
      (async (serial, args) => {
        const r = await runOnDevice(serial, args, { timeoutMs: 10000 });
        return { ok: r.ok, stdout: r.stdout, stderr: r.stderr };
      });
    this.now = opts.now ?? (() => Date.now());
    this.fetchImpl = opts.fetchImpl ?? ((url) => fetch(url));
    this.freeSpace = opts.freeSpace ?? freeSpaceGB;
    this.drives = opts.drives ?? (() => listDrives(this.freeSpace));
    this.pidAlive = opts.pidAlive ?? defaultPidAlive;
    this.hostResources = opts.hostResources ?? readHostResources;
    this.loadProbe = opts.loadProbe ?? defaultLoadProbe;
    this.loadTiming = { ...DEFAULT_LOAD_TEST_TIMING, ...(opts.loadTiming ?? {}) };
    this.loadTestsFile = opts.loadTestsFile ?? defaultLoadTestsFile(this.env);
  }

  sdkRoot(): string {
    return findSdk(this.env);
  }

  paths() {
    const root = this.sdkRoot();
    const win = process.platform === "win32";
    return {
      root,
      emulator: join(root, "emulator", win ? "emulator.exe" : "emulator"),
      sdkmanager: join(root, "cmdline-tools", "latest", "bin", win ? "sdkmanager.bat" : "sdkmanager"),
      avdmanager: join(root, "cmdline-tools", "latest", "bin", win ? "avdmanager.bat" : "avdmanager"),
    };
  }

  private toolEnv(): Record<string, string> {
    const root = this.sdkRoot();
    const java = findJavaHome(this.env);
    return { ANDROID_SDK_ROOT: root, ANDROID_HOME: root, ...(java ? { JAVA_HOME: java } : {}) };
  }

  /**
   * Emulators that adb lists.
   * Ready emulators ("device") are mapped to their AVD name.
   * Emulators that are still offline/unauthorized are only counted: the emulator console answers too slowly
   * during boot, so they get matched to a start tracked by AdbOrbit later.
   */
  private async adbEmulators(): Promise<{ named: Map<string, { serial: string; state: string }>; unnamed: Array<{ serial: string; state: string }> }> {
    const named = new Map<string, { serial: string; state: string }>();
    const unnamed: Array<{ serial: string; state: string }> = [];
    let devices: Device[];
    try {
      devices = await this.devices();
    } catch {
      return { named, unnamed };
    }
    const emulators = devices.filter((d) => /^emulator-\d+$/.test(d.serial));
    for (const d of emulators) {
      if (d.state !== "device") unnamed.push({ serial: d.serial, state: d.state });
    }
    // Ask all ready emulators at the same time: a booting emulator can answer slowly.
    await Promise.all(
      emulators
        .filter((d) => d.state === "device")
        .map(async (d) => {
          const res = await this.adbOn(d.serial, ["emu", "avd", "name"]);
          const name = res.ok ? res.stdout.split(/\r?\n/)[0].trim() : "";
          if (name) named.set(name, { serial: d.serial, state: d.state });
        }),
    );
    return { named, unnamed };
  }

  async listAvds(): Promise<AvdInfo[]> {
    const home = avdHome(this.env);
    const entries = await readdir(home, { withFileTypes: true }).catch(() => []);
    const { named: inAdb, unnamed } = await this.adbEmulators();
    const avds: AvdInfo[] = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".ini")) continue;
      const name = e.name.slice(0, -4);
      const ini = await readFile(join(home, e.name), "utf8").catch(() => "");
      const pathMatch = /^path=(.+)$/m.exec(ini);
      if (!pathMatch) continue;
      const dir = pathMatch[1].trim();
      const config = await readFile(join(dir, "config.ini"), "utf8").catch(() => null);
      if (config === null) continue;
      const dev = inAdb.get(name);
      const avd = parseAvdConfig(name, config, dev?.serial ?? null, dir);
      avd.adbState = dev?.state ?? null;
      if (dev && dev.state === "device") {
        // Ready in adb, so it is no longer "starting".
        this.starting.delete(name);
      } else {
        // Either adb already lists it as offline/unauthorized, or adb does not list it yet.
        const tracked = this.starting.get(name);
        if (dev) {
          avd.running = false;
          avd.starting = true;
          avd.adbState = dev.state;
        } else if (tracked) {
          if (this.pidAlive(tracked.pid)) avd.starting = true;
          else this.starting.delete(name);
        }
        if (avd.starting && tracked) avd.startedAt = tracked.at;
      }
      avds.push(avd);
    }
    // Forget tracked starts for AVDs that were deleted.
    for (const name of [...this.starting.keys()]) {
      if (!avds.some((a) => a.name === name)) this.starting.delete(name);
    }
    // AVDs that AdbOrbit started and that adb lists without a usable name: match them only when it is clear.
    const waiting = avds.filter((a) => a.starting && a.serial === null);
    if (waiting.length === 1 && unnamed.length === 1) {
      waiting[0].serial = unnamed[0].serial;
      waiting[0].adbState = unnamed[0].state;
    }
    return avds.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** System images that are already on disk. */
  async installedImages(): Promise<SystemImage[]> {
    const base = join(this.sdkRoot(), "system-images");
    const images: SystemImage[] = [];
    for (const api of await readdir(base).catch(() => [])) {
      for (const tag of await readdir(join(base, api)).catch(() => [])) {
        for (const abi of await readdir(join(base, api, tag)).catch(() => [])) {
          const img = parseImagePackage(`system-images;${api};${tag};${abi}`, true);
          if (img) images.push(img);
        }
      }
    }
    return images;
  }

  async info(): Promise<EmulatorInfo> {
    const root = this.sdkRoot();
    const p = this.paths();
    const sdk = {
      root,
      exists: existsSync(root),
      emulator: existsSync(p.emulator),
      tools: existsSync(p.sdkmanager) && existsSync(p.avdmanager),
      java: findJavaHome(this.env),
    };
    const baseInfo = { drives: this.drives(), minFreeGB: AVD_MIN_FREE_GB };
    if (!sdk.exists) {
      return { sdk, avds: [], images: [], imagesNote: "Android-SDK nicht gefunden. Setze ANDROID_HOME oder ADBORBIT_SDK_ROOT auf den SDK-Ordner.", ...baseInfo };
    }
    const avds = await this.listAvds();
    let images: SystemImage[] = [];
    let imagesNote: string | null = null;
    if (sdk.tools) {
      const list = await this.cachedList();
      if (list) {
        images = mergeImages(list.installed, list.available);
      } else {
        images = mergeImages(
          (await this.installedImages()).map((i) => i.package),
          [],
        );
        imagesNote = "Die Liste der ladbaren Android-Versionen konnte nicht geladen werden. Nur installierte Bilder werden angezeigt.";
      }
    } else {
      images = mergeImages(
        (await this.installedImages()).map((i) => i.package),
        [],
      );
      imagesNote = "SDK-Werkzeuge fehlen. Lade sie, um neue Emulatoren zu erstellen und weitere Android-Versionen zu laden.";
    }
    if (sdk.tools && !sdk.java) {
      imagesNote = "Kein Java 17 oder neuer gefunden. sdkmanager und avdmanager brauchen Java (z. B. von Android Studio).";
    }
    return { sdk, avds, images, imagesNote, ...baseInfo };
  }

  private async cachedList(): Promise<{ installed: string[]; available: string[] } | null> {
    const maxAge = 5 * 60_000;
    if (this.listCache && this.now() - this.listCache.at < maxAge) return this.listCache;
    const p = this.paths();
    const res = await this.exec([p.sdkmanager, `--sdk_root=${this.sdkRoot()}`, "--list"], {
      env: this.toolEnv(),
      timeoutMs: 120_000,
    });
    if (!res.ok) return null;
    const parsed = parseSdkmanagerList(res.output);
    if (parsed.installed.length === 0 && parsed.available.length === 0) return null;
    this.listCache = { at: this.now(), ...parsed };
    return this.listCache;
  }

  /**
   * Download and unpack the Android SDK command-line tools into the SDK.
   * A second call while the first is still running waits for the same result and starts no second download.
   */
  async installTools(): Promise<ActionResult> {
    if (this.toolsInstall) return this.toolsInstall;
    this.toolsInstall = this.doInstallTools().finally(() => {
      this.toolsInstall = null;
    });
    return this.toolsInstall;
  }

  private async doInstallTools(): Promise<ActionResult> {
    const p = this.paths();
    if (existsSync(p.sdkmanager) && existsSync(p.avdmanager)) {
      return { ok: true, message: "Die SDK-Werkzeuge sind schon installiert." };
    }
    if (!existsSync(p.root)) {
      return { ok: false, message: `Android-SDK nicht gefunden: ${p.root}. Setze ANDROID_HOME oder ADBORBIT_SDK_ROOT.` };
    }
    const work = join(tmpdir(), `adborbit-tools-${randomUUID()}`);
    try {
      report(5, "SDK-Werkzeuge: Starte Download …", "step");
      const res = await this.fetchImpl(CMDLINE_TOOLS_URL);
      if (!res.ok) return { ok: false, message: `Download fehlgeschlagen: HTTP ${res.status}.` };
      const headerLength = Number(res.headers.get("content-length"));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
      const chunks: Uint8Array[] = [];
      const hash = createHash("sha256");
      let loaded = 0;
      let lastPct = -1;
      let lastBucket = -1;
      const add = (chunk: Uint8Array) => {
        if (chunk.length === 0) return;
        chunks.push(chunk);
        hash.update(chunk);
        loaded += chunk.length;
        if (total > 0) {
          const pct = Math.min(100, Math.floor((loaded / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            const overall = 5 + Math.round((pct / 100) * 80);
            report(overall, `SDK-Werkzeuge: Download ${pct} % (${mb(loaded)} von ${mb(total)})`, "step");
          }
        } else {
          const bucket = Math.floor(loaded / (5 * 1024 * 1024));
          if (bucket !== lastBucket) {
            lastBucket = bucket;
            report(6, `SDK-Werkzeuge: Downloade … (${mb(loaded)} geladen)`, "step");
          }
        }
      };
      if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) add(value);
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        add(new Uint8Array(await res.arrayBuffer()));
      }
      if (total > 0 && loaded > 0 && lastPct < 100) {
        lastPct = Math.min(100, Math.round((loaded / total) * 100));
        const overall = 5 + Math.round((lastPct / 100) * 80);
        report(overall, `SDK-Werkzeuge: Download ${lastPct} % (${mb(loaded)} von ${mb(total)})`, "step");
      }
      const bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      const digest = hash.digest("hex");
      if (digest !== CMDLINE_TOOLS_SHA256) {
        return { ok: false, message: "Der Download ist beschädigt (Prüfsumme stimmt nicht). Bitte erneut versuchen." };
      }
      report(88, `SDK-Werkzeuge: Download fertig (${mb(loaded)}). Entpacke Paket …`, "step");
      await mkdir(work, { recursive: true });
      const zip = join(work, "cmdline-tools.zip");
      await writeFile(zip, bytes);
      const extractDir = join(work, "x");
      await mkdir(extractDir, { recursive: true });
      const tarExe =
        process.platform === "win32" ? join(this.env.SystemRoot?.trim() || "C:\\Windows", "System32", "tar.exe") : "tar";
      const tarRes = await this.exec([tarExe, "-xf", zip, "-C", extractDir], { timeoutMs: 180_000 });
      if (!tarRes.ok) return { ok: false, message: `Entpacken fehlgeschlagen: ${tail(tarRes.output)}` };
      report(92, "SDK-Werkzeuge: Paket entpackt. Kopiere Dateien in das SDK …", "step");
      const target = join(p.root, "cmdline-tools", "latest");
      await rm(target, { recursive: true, force: true });
      await mkdir(join(p.root, "cmdline-tools"), { recursive: true });
      await cp(join(extractDir, "cmdline-tools"), target, { recursive: true });
      if (!existsSync(p.sdkmanager) || !existsSync(p.avdmanager)) {
        return { ok: false, message: "Die SDK-Werkzeuge wurden entpackt, aber sdkmanager/avdmanager fehlen." };
      }
      this.listCache = null;
      report(94, "SDK-Werkzeuge: Dateien kopiert, prüfe Installation …", "step");
      return { ok: true, message: "SDK-Werkzeuge geladen. Neue Emulatoren und weitere Android-Versionen sind jetzt möglich." };
    } catch (err) {
      return { ok: false, message: `SDK-Werkzeuge konnten nicht geladen werden: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** Download one system image with sdkmanager. */
  async installImage(pkg: string): Promise<ActionResult> {
    const img = parseImagePackage(pkg, false);
    if (!img) return { ok: false, message: "Ungültiges Systemabbild." };
    const p = this.paths();
    if (!existsSync(p.sdkmanager)) return { ok: false, message: "Die SDK-Werkzeuge fehlen. Lade sie zuerst." };
    if ((await this.installedImages()).some((i) => i.package === img.package)) {
      return { ok: true, message: `Das Systemabbild ist schon installiert (${img.label}).` };
    }
    const parser = new SdkmanagerProgressParser();
    let lastPercent = -1;
    let lastText = "";
    const handleProgress = (item: SdkmanagerProgress) => {
      const percent = Math.max(1, Math.min(100, Math.round(item.percent)));
      const text = sdkmanagerProgressText(item.label);
      if (percent < lastPercent) return;
      if (percent === lastPercent && text === lastText) return;
      lastPercent = percent;
      lastText = text;
      report(percent, `Systemabbild: ${text}`, "step");
    };
    const res = await this.exec([p.sdkmanager, `--sdk_root=${this.sdkRoot()}`, img.package], {
      env: this.toolEnv(),
      stdin: "y\n".repeat(20),
      timeoutMs: 30 * 60_000,
      onOutput: (chunk) => {
        for (const item of parser.feed(chunk)) handleProgress(item);
      },
    });
    for (const item of parser.flush()) handleProgress(item);
    this.listCache = null;
    const installedNow = (await this.installedImages()).some((i) => i.package === img.package);
    if (res.ok && installedNow) return { ok: true, message: `Systemabbild geladen: ${img.label}.` };
    return { ok: false, message: `Systemabbild konnte nicht geladen werden: ${tail(res.output, 300) || "sdkmanager meldet einen Fehler."}` };
  }

  /** Create a new emulator (AVD) from an installed system image on the selected drive. */
  async createAvd(name: string, pkg: string, drive?: string, input: Partial<Record<keyof AvdSpec, unknown>> = {}): Promise<ActionResult> {
    if (!AVD_NAME_RE.test(name)) {
      return { ok: false, message: "Ungültiger Name. Erlaubt sind Buchstaben, Zahlen, Punkt, Bindestrich und Unterstrich (höchstens 40 Zeichen)." };
    }
    const img = parseImagePackage(pkg, false);
    if (!img) return { ok: false, message: "Ungültiges Systemabbild." };
    const validated = validateAvdSpec(input);
    if (!validated.ok) return { ok: false, message: validated.message };
    const spec = validated.spec;
    const p = this.paths();
    if (!existsSync(p.avdmanager)) return { ok: false, message: "Die SDK-Werkzeuge fehlen. Lade sie zuerst." };
    if (!(await this.installedImages()).some((i) => i.package === img.package)) {
      return { ok: false, message: "Das Systemabbild ist noch nicht installiert. Lade es zuerst." };
    }
    if ((await this.listAvds()).some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, message: `Einen Emulator „${name}“ gibt es schon. Wähle einen anderen Namen.` };
    }
    const home = avdHome(this.env);
    await mkdir(home, { recursive: true });
    const homeRoot = driveRootOf(home);
    const requested = drive?.trim() ?? "";
    const drives = this.drives();
    const target = requested
      ? drives.find((d) => driveKey(d.root) === driveKey(requested))
      : drives.find((d) => driveKey(d.root) === driveKey(homeRoot));
    if (!target) {
      return {
        ok: false,
        message: requested
          ? `Laufwerk „${requested}“ gibt es nicht. Wähle ein anderes Laufwerk.`
          : `Das Laufwerk von ${home} wurde nicht gefunden. Wähle ein Laufwerk.`,
      };
    }
    const free = this.freeSpace(target.root) ?? target.freeGB;
    const needGB = Math.max(AVD_MIN_FREE_GB, Math.round((spec.storageGB * AVD_SPACE_FACTOR + AVD_CREATE_RESERVE_GB) * 10) / 10);
    if (free !== null && free < needGB) {
      return {
        ok: false,
        message: `Zu wenig freier Speicher auf Laufwerk ${target.label}: dort sind nur ${free.toFixed(1)} GB frei, nötig sind etwa ${needGB} GB (${spec.storageGB} GB Datenpartition plus Reserve). Wähle ein anderes Laufwerk oder schaffe Platz auf ${target.label}.`,
      };
    }
    const onHomeDrive = target.root.trim().toLowerCase() === homeRoot.toLowerCase();
    const avdDirPath = onHomeDrive ? join(home, `${name}.avd`) : join(target.root, "Android", "avd", `${name}.avd`);
    if (!onHomeDrive) {
      if (existsSync(avdDirPath)) {
        return { ok: false, message: `Der Ordner ${avdDirPath} existiert schon. Wähle einen anderen Namen oder ein anderes Laufwerk.` };
      }
      await mkdir(join(target.root, "Android", "avd"), { recursive: true });
    }
    // avdmanager keeps the small .ini file in the AVD home folder. With -p the AVD folder (and user data)
    // is created on the selected drive. The emulator finds it through the .ini file and AdbOrbit lists it there too.
    const argv = [p.avdmanager, "create", "avd", "-n", name, "-k", img.package, "-d", "pixel_6"];
    if (!onHomeDrive) argv.push("-p", avdDirPath);
    const res = await this.exec(argv, {
      env: this.toolEnv(),
      stdin: "no\n",
      timeoutMs: 180_000,
    });
    const created = existsSync(join(home, `${name}.ini`)) && existsSync(join(avdDirPath, "config.ini"));
    if (res.ok && created) {
      await this.setAvdSpec(name, spec);
      return {
        ok: true,
        message: `Emulator „${name}“ erstellt (${img.label}) auf Laufwerk ${target.label}: ${spec.cores} Kerne, ${spec.ramGB} GB RAM, ${spec.storageGB} GB Speicher. Speicherort: ${avdDirPath}. Klicke auf „Starten“, um ihn zu booten.`,
      };
    }
    return { ok: false, message: `Emulator konnte nicht erstellt werden: ${tail(res.output, 300) || "avdmanager meldet einen Fehler."}` };
  }

  /** Start an emulator in its own window. It keeps running when AdbOrbit stops. */
  async startAvd(name: string): Promise<ActionResult> {
    if (!AVD_NAME_RE.test(name)) return { ok: false, message: "Ungültiger Name." };
    const avd = (await this.listAvds()).find((a) => a.name === name);
    if (!avd) return { ok: false, message: `Einen Emulator „${name}“ gibt es nicht.` };
    if (avd.running) {
      this.starting.delete(name);
      return { ok: true, message: `Emulator „${name}“ läuft schon (${avd.serial}).` };
    }
    const p = this.paths();
    if (!existsSync(p.emulator)) return { ok: false, message: "Der Android-Emulator ist nicht installiert (emulator/emulator.exe fehlt im SDK)." };

    // Check disk space before the start: the emulator needs 1.2 times the data partition size (at least 6 GB).
    const dir = await this.avdDir(name);
    const cfg = await readFile(join(dir, "config.ini"), "utf8").catch(() => null);
    const dataGB = cfg ? parseDataPartitionGB(cfg) : null;
    const freeGB = this.freeSpace(dir);
    const needGB = Math.max(AVD_DATA_MAX_GB, dataGB ?? AVD_DATA_MAX_GB) * AVD_SPACE_FACTOR;
    if (cfg && freeGB !== null && freeGB < needGB) {
      const drive = /^([A-Za-z]:)/.exec(dir)?.[0];
      const where = drive ?? "dem Laufwerk";
      return {
        ok: false,
        message: `Emulator „${name}“ kann nicht starten: auf ${where} sind nur ${freeGB.toFixed(1)} GB frei, der Emulator braucht ${needGB.toFixed(1)} GB für die Datenpartition (${Math.max(AVD_DATA_MAX_GB, dataGB ?? AVD_DATA_MAX_GB)} GB). Schaffe Platz auf ${where} oder verschiebe den Emulator auf ein anderes Laufwerk.`,
      };
    }

    if (process.platform === "win32") {
      const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
      // The emulator keeps the log files open while it runs, so use fixed names per AVD.
      const outLog = join(tmpdir(), `adborbit-emu-${name}.out.log`);
      const errLog = join(tmpdir(), `adborbit-emu-${name}.err.log`);
      const resFile = join(tmpdir(), `adborbit-emu-${name}.result.txt`);
      const script =
        `$out = ${q(outLog)}; $err = ${q(errLog)}; $res = ${q(resFile)}; ` +
        `Remove-Item -Force -ErrorAction SilentlyContinue $res; ` +
        `$p = Start-Process -FilePath ${q(p.emulator)} -ArgumentList ${q("-avd")},${q(name)} -PassThru -RedirectStandardOutput $out -RedirectStandardError $err; ` +
        `Start-Sleep -Milliseconds 2500; ` +
        `if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { Set-Content -Path $res -Value "PID=$($p.Id)" } ` +
        `else { Set-Content -Path $res -Value "EXITED"; exit 1 }`;
      // No pipes here: the emulator inherits handles from PowerShell, and open pipes would block the answer.
      const res = await this.exec(["powershell.exe", "-NoProfile", "-Command", script], {
        env: this.toolEnv(),
        timeoutMs: 30_000,
        ignoreOutput: true,
      });
      const result = await readFile(resFile, "utf8").catch(() => "");
      await rm(resFile, { force: true }).catch(() => {});
      const pid = res.ok ? /PID=(\d+)/.exec(result)?.[1] : undefined;
      if (pid) {
        this.starting.set(name, { pid: Number(pid), at: this.now() });
        return {
          ok: true,
          message: `Emulator „${name}“ startet (PID ${pid}). Das Booten dauert ein bis zwei Minuten, dann steht er in der Geräteliste.`,
        };
      }
      const outText = await readFile(outLog, "utf8").catch(() => "");
      const errText = await readFile(errLog, "utf8").catch(() => "");
      await rm(outLog, { force: true }).catch(() => {});
      await rm(errLog, { force: true }).catch(() => {});
      const detail = explainEmulatorStartError(`${errText}\n${outText}`.trim() || result);
      return { ok: false, message: `Emulator konnte nicht gestartet werden: ${detail || "unbekannter Fehler"}` };
    }

    try {
      const proc = Bun.spawn([p.emulator, "-avd", name], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      proc.unref();
      this.starting.set(name, { pid: proc.pid, at: this.now() });
      return {
        ok: true,
        message: `Emulator „${name}“ startet (PID ${proc.pid}). Das Booten dauert ein bis zwei Minuten, dann steht er in der Geräteliste.`,
      };
    } catch (err) {
      return { ok: false, message: `Emulator konnte nicht gestartet werden: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Stop a running emulator with `adb emu kill`. */
  async stopAvd(name: string): Promise<ActionResult> {
    if (!AVD_NAME_RE.test(name)) return { ok: false, message: "Ungültiger Name." };
    const avd = (await this.listAvds()).find((a) => a.name === name);
    if (!avd) return { ok: false, message: `Einen Emulator „${name}“ gibt es nicht.` };
    if (avd.starting) {
      return { ok: true, message: `Emulator „${name}“ startet noch und ist noch nicht in adb bereit. Warte kurz, dann stoppe ihn erneut.` };
    }
    if (!avd.running || !avd.serial) return { ok: true, message: `Emulator „${name}“ läuft gerade nicht.` };
    const res = await this.adbOn(avd.serial, ["emu", "kill"]);
    if (!res.ok) {
      return { ok: false, message: `Emulator konnte nicht beendet werden: ${tail(res.stderr || res.stdout, 300) || "adb meldet einen Fehler."}` };
    }
    // Wait until adb no longer lists the emulator.
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const still = await this.devices()
        .then((list) => list.some((d) => d.serial === avd.serial))
        .catch(() => false);
      if (!still) return { ok: true, message: `Emulator „${name}“ (${avd.serial}) beendet.` };
    }
    return { ok: true, message: `Emulator „${name}“ (${avd.serial}) wird beendet.` };
  }

  /** Folder of an AVD (from its .ini file), or the default folder. */
  private async avdDir(name: string): Promise<string> {
    const home = avdHome(this.env);
    const ini = await readFile(join(home, `${name}.ini`), "utf8").catch(() => "");
    return /^path=(.+)$/m.exec(ini)?.[1].trim() || join(home, `${name}.avd`);
  }

  /** Save cores, RAM and data partition size in the config.ini of an AVD. */
  private async setAvdSpec(name: string, spec: AvdSpec): Promise<void> {
    const dir = await this.avdDir(name);
    const cfgPath = join(dir, "config.ini");
    const cfg = await readFile(cfgPath, "utf8").catch(() => null);
    if (cfg === null) return;
    const entries: Array<[string, string]> = [
      ["hw.cpu.ncore", String(spec.cores)],
      ["hw.ramSize", `${spec.ramGB}G`],
      ["disk.dataPartition.size", `${spec.storageGB}G`],
    ];
    let next = cfg;
    for (const [key, value] of entries) {
      const line = `${key}=${value}`;
      const re = new RegExp(`^${key.replace(/\./g, "\\.")}\\s*=.*$`, "m");
      next = re.test(next) ? next.replace(re, line) : `${next.trimEnd()}\r\n${line}\r\n`;
    }
    await writeFile(cfgPath, next).catch(() => {});
  }

  /** Change cores, RAM or storage of an existing AVD. The AVD must be stopped. */
  async updateAvdSpec(name: string, input: Partial<Record<keyof AvdSpec, unknown>>): Promise<ActionResult> {
    if (!AVD_NAME_RE.test(name)) return { ok: false, message: "Ungültiger Name." };
    const avd = (await this.listAvds()).find((a) => a.name === name);
    if (!avd) return { ok: false, message: `Einen Emulator „${name}“ gibt es nicht.` };
    if (avd.running) {
      return { ok: false, message: `Emulator „${name}“ läuft noch. Stoppe ihn zuerst, bevor du Kerne, RAM oder Speicher änderst.` };
    }
    if (avd.starting) {
      return { ok: false, message: `Emulator „${name}“ startet noch. Warte, bis er gestoppt ist, bevor du Kerne, RAM oder Speicher änderst.` };
    }
    const validated = validateAvdSpec(input, { cores: avd.cores, ramGB: avd.ramGB, storageGB: avd.storageGB });
    if (!validated.ok) return { ok: false, message: validated.message };
    await this.setAvdSpec(name, validated.spec);
    return {
      ok: true,
      message: `Einstellungen für „${name}“ gespeichert: ${validated.spec.cores} Kerne, ${validated.spec.ramGB} GB RAM, ${validated.spec.storageGB} GB Speicher. Sie gelten beim nächsten Start.`,
    };
  }

  /** Estimate how many emulators can run at the same time with the given settings. */
  async benchmark(
    input: Partial<Record<keyof AvdSpec, unknown>> & { drive?: unknown } = {},
  ): Promise<{ ok: true; result: BenchmarkResult } | { ok: false; message: string }> {
    const validated = validateAvdSpec(input);
    if (!validated.ok) return { ok: false, message: validated.message };
    const drives = this.drives();
    const requested = typeof input.drive === "string" ? input.drive.trim() : "";
    let target = requested ? drives.find((d) => driveKey(d.root) === driveKey(requested)) : undefined;
    if (requested && !target) return { ok: false, message: `Laufwerk „${requested}“ gibt es nicht.` };
    if (!target) target = [...drives].sort((a, b) => (b.freeGB ?? -1) - (a.freeGB ?? -1))[0];
    const diskFreeGB = target?.freeGB ?? null;
    const avds = await this.listAvds();
    const host = this.hostResources();
    const result = estimateEmulatorCount(host, validated.spec, diskFreeGB, target?.label ?? null, {
      configured: avds.length,
      running: avds.filter((a) => a.running || a.starting).length,
    });
    result.configuredPlan = planConfiguredEmulators(avds, host, drives);
    return { ok: true, result };
  }

  private async measureBaseline(baselineMs: number): Promise<{ cpuPercent: number; freeRamGB: number }> {
    const a = this.loadProbe();
    await sleep(Math.max(1, baselineMs));
    const b = this.loadProbe();
    return {
      cpuPercent: cpuPercentBetween(a, b),
      freeRamGB: Math.round(((a.freeRamGB + b.freeRamGB) / 2) * 100) / 100,
    };
  }

  private async measureLoadWindow(
    durationMs: number,
    sampleMs: number,
  ): Promise<{ cpuPercent: number; freeRamGB: number; actualMs: number }> {
    const started = performance.now();
    const interval = Math.max(1, sampleMs);
    const intervals = Math.max(1, Math.round(durationMs / interval));
    let prev = this.loadProbe();
    let cpuSum = 0;
    let freshSum = 0;
    for (let i = 0; i < intervals; i++) {
      await sleep(interval);
      const next = this.loadProbe();
      cpuSum += cpuPercentBetween(prev, next);
      freshSum += next.freeRamGB;
      prev = next;
    }
    return {
      cpuPercent: Math.round((cpuSum / intervals) * 10) / 10,
      freeRamGB: Math.round((freshSum / intervals) * 100) / 100,
      actualMs: Math.round(performance.now() - started),
    };
  }

  private async waitForLoadTestBoot(
    name: string,
    timing: LoadTestTiming,
  ): Promise<{ ok: true; serial: string; bootMs: number } | { ok: false; serial: string | null; message: string }> {
    const started = performance.now();
    let serial: string | null = null;
    let lastState = "startet";
    while (performance.now() - started < timing.bootTimeoutMs) {
      const avd = (await this.listAvds()).find((a) => a.name === name);
      if (avd?.serial) serial = avd.serial;
      if (avd?.running && avd.serial) {
        const res = await this.adbOn(avd.serial, ["shell", "getprop", "sys.boot_completed"]);
        if (res.ok && res.stdout.trim() === "1") {
          return { ok: true, serial: avd.serial, bootMs: Math.round(performance.now() - started) };
        }
        lastState = "Android bootet noch";
      } else if (avd?.starting) {
        lastState = avd.adbState ? `adb: ${avd.adbState}` : "noch nicht in adb";
      } else if (!this.starting.has(name)) {
        return {
          ok: false,
          serial,
          message: `Lasttest abgebrochen: Emulator „${name}“ ist während des Starts beendet worden.`,
        };
      }
      const elapsed = performance.now() - started;
      report(Math.min(50, 18 + Math.round((elapsed / timing.bootTimeoutMs) * 32)), `Lasttest: warte auf Boot (${lastState}) …`);
      await sleep(Math.max(1, Math.min(timing.pollMs, Math.max(1, timing.bootTimeoutMs - elapsed))));
    }
    return {
      ok: false,
      serial,
      message: `Lasttest abgebrochen: Emulator „${name}“ war nach ${Math.max(1, Math.round(timing.bootTimeoutMs / 1000))} s nicht fertig gebootet.`,
    };
  }

  private async ensureStoppedAfterLoadTest(
    name: string,
    knownSerial: string | null,
    timing: LoadTestTiming,
  ): Promise<ActionResult> {
    const poll = Math.max(1, Math.min(250, timing.pollMs));
    const find = async () => (await this.listAvds()).find((a) => a.name === name);
    const gone = (avd: AvdInfo | undefined) => !avd || (!avd.running && !avd.starting);
    let avd = await find();
    if (gone(avd)) return { ok: true, message: `Emulator „${name}“ ist gestoppt.` };
    let lastMessage = "";
    const serial = avd?.serial ?? knownSerial;
    if (serial) {
      const kill = await this.adbOn(serial, ["emu", "kill"]).catch(() => ({ ok: false, stdout: "", stderr: "" }));
      if (kill.ok) lastMessage = `Emulator „${name}“ (${serial}) beendet.`;
      for (let i = 0; i < 20; i++) {
        await sleep(poll);
        avd = await find();
        if (gone(avd)) return { ok: true, message: lastMessage || `Emulator „${name}“ gestoppt.` };
      }
    }
    avd = await find();
    if (avd?.running && avd.serial) {
      const stopped = await this.stopAvd(name);
      lastMessage = stopped.message;
      if (stopped.ok) {
        for (let i = 0; i < 20; i++) {
          await sleep(poll);
          avd = await find();
          if (gone(avd)) return { ok: true, message: lastMessage };
        }
      }
    }
    const tracked = this.starting.get(name);
    if (tracked) {
      if (process.platform === "win32") {
        await this.exec(["taskkill.exe", "/PID", String(tracked.pid), "/T", "/F"], { timeoutMs: 15000 }).catch(() => undefined);
      } else {
        try {
          process.kill(tracked.pid, "SIGTERM");
        } catch {
          // Already gone.
        }
      }
      this.starting.delete(name);
      for (let i = 0; i < 20; i++) {
        await sleep(poll);
        avd = await find();
        if (gone(avd)) return { ok: true, message: `Emulator „${name}“ beendet.` };
      }
    }
    avd = await find();
    if (gone(avd)) return { ok: true, message: lastMessage || `Emulator „${name}“ gestoppt.` };
    return { ok: false, message: lastMessage || `Emulator „${name}“ läuft noch und konnte nicht gestoppt werden.` };
  }

  /** Start one stopped emulator, measure host CPU and RAM for a few seconds, then stop it again. */
  async loadTest(name: string, timingOverride: Partial<LoadTestTiming> = {}): Promise<LoadTestResult> {
    const timing = { ...this.loadTiming, ...timingOverride };
    const base = {
      ok: false,
      message: "",
      name,
      serial: null as string | null,
      bootMs: null as number | null,
      measureMs: 0,
      baselineCpuPercent: 0,
      loadCpuPercent: 0,
      cpuImpactPercent: 0,
      baselineFreeRamGB: 0,
      loadFreeRamGB: 0,
      ramUsedGB: 0,
      stopped: false,
      stopMessage: "",
      finishedAt: null as string | null,
      spec: { ...DEFAULT_AVD_SPEC },
    };
    if (!AVD_NAME_RE.test(name)) return { ...base, message: "Ungültiger Name." };
    const avd = (await this.listAvds()).find((a) => a.name === name);
    if (!avd) return { ...base, message: `Einen Emulator „${name}“ gibt es nicht.` };
    const spec: AvdSpec = { cores: avd.cores, ramGB: avd.ramGB, storageGB: avd.storageGB };
    if (avd.running) {
      return { ...base, spec, message: `Emulator „${name}“ läuft schon (${avd.serial}). Der Lasttest startet nur einen gestoppten Emulator.` };
    }
    if (avd.starting) {
      return { ...base, spec, message: `Emulator „${name}“ startet noch. Warte, bis er gestoppt ist, bevor du den Lasttest startest.` };
    }
    report(6, `Lasttest: Messe ruhenden PC …`);
    const baseline = await this.measureBaseline(timing.baselineMs);
    report(12, `Lasttest: Starte Emulator „${name}“ …`);
    const startRes = await this.startAvd(name);
    if (!startRes.ok) return { ...base, spec, message: `Lasttest konnte nicht starten: ${startRes.message}` };
    let serial: string | null = null;
    let bootMs: number | null = null;
    let measureMs = 0;
    let loadCpu = 0;
    let loadFreeRam = 0;
    let failure: string | null = null;
    let stopped = false;
    let stopMessage = "";
    try {
      report(18, `Lasttest: Warte auf Boot von „${name}“ …`);
      const boot = await this.waitForLoadTestBoot(name, timing);
      serial = boot.serial;
      if (!boot.ok) {
        failure = boot.message;
      } else {
        bootMs = boot.bootMs;
        await sleep(Math.max(1, timing.settleMs));
        report(58, `Lasttest: Emulator gebootet (${(bootMs / 1000).toFixed(1)} s). Messe CPU und RAM …`);
        const load = await this.measureLoadWindow(timing.measureMs, timing.sampleMs);
        loadCpu = load.cpuPercent;
        loadFreeRam = load.freeRamGB;
        measureMs = load.actualMs;
      }
    } finally {
      report(90, `Lasttest: Stoppe Emulator „${name}“ …`);
      const stop = await this.ensureStoppedAfterLoadTest(name, serial, timing);
      stopped = stop.ok;
      stopMessage = stop.message;
    }
    if (failure) {
      return {
        ...base,
        spec,
        serial,
        stopped,
        stopMessage,
        message: stopped ? failure : `${failure} ${stopMessage}`,
      };
    }
    const cpuImpactPercent = Math.max(0, Math.round((loadCpu - baseline.cpuPercent) * 10) / 10);
    const ramUsedGB = Math.max(0, Math.round((baseline.freeRamGB - loadFreeRam) * 100) / 100);
    const summary = `Lasttest für „${name}“ fertig: Boot in ${((bootMs ?? 0) / 1000).toFixed(1)} s, CPU-Mehrlast ca. ${cpuImpactPercent} %, RAM ca. ${ramUsedGB} GB.`;
    let finishedAt: string | null = null;
    let saveError = "";
    if (stopped) {
      try {
        const saved = await addLoadTest(this.loadTestsFile, {
          finishedAt: new Date(this.now()).toISOString(),
          name,
          serial,
          bootMs,
          measureMs,
          baselineCpuPercent: baseline.cpuPercent,
          loadCpuPercent: loadCpu,
          cpuImpactPercent,
          baselineFreeRamGB: baseline.freeRamGB,
          loadFreeRamGB: loadFreeRam,
          ramUsedGB,
          spec,
        });
        finishedAt = saved.finishedAt;
      } catch (err) {
        saveError = err instanceof Error ? err.message : String(err);
      }
    }
    const savedNote = stopped
      ? finishedAt
        ? " Ergebnis gespeichert."
        : ` Ergebnis konnte nicht gespeichert werden: ${saveError || "Unbekannter Fehler."}`
      : "";
    return {
      ...base,
      ok: stopped,
      spec,
      serial,
      bootMs,
      measureMs,
      baselineCpuPercent: baseline.cpuPercent,
      loadCpuPercent: loadCpu,
      cpuImpactPercent,
      baselineFreeRamGB: baseline.freeRamGB,
      loadFreeRamGB: loadFreeRam,
      ramUsedGB,
      stopped,
      stopMessage,
      finishedAt,
      message: stopped
        ? `${summary} Emulator wieder gestoppt.${savedNote}`
        : `${summary} Emulator konnte nicht gestoppt werden: ${stopMessage}`,
    };
  }

  /** Saved load test results, newest first. */
  async loadTestHistory(): Promise<SavedLoadTest[]> {
    return loadLoadTests(this.loadTestsFile);
  }

  /** Delete an emulator that is not running. */
  async deleteAvd(name: string): Promise<ActionResult> {
    if (!AVD_NAME_RE.test(name)) return { ok: false, message: "Ungültiger Name." };
    const avd = (await this.listAvds()).find((a) => a.name === name);
    if (!avd) return { ok: false, message: `Einen Emulator „${name}“ gibt es nicht.` };
    if (avd.running) return { ok: false, message: `Emulator „${name}“ läuft noch (${avd.serial}). Stoppe ihn zuerst.` };
    if (avd.starting) return { ok: false, message: `Emulator „${name}“ startet noch. Warte, bis er gebootet hat, und lösche ihn dann.` };
    const p = this.paths();
    if (!existsSync(p.avdmanager)) return { ok: false, message: "Die SDK-Werkzeuge fehlen. Lade sie zuerst." };
    const res = await this.exec([p.avdmanager, "delete", "avd", "-n", name], { env: this.toolEnv(), stdin: "no\n", timeoutMs: 60_000 });
    const gone = !existsSync(join(avdHome(this.env), `${name}.ini`));
    if (res.ok && gone) return { ok: true, message: `Emulator „${name}“ gelöscht.` };
    return { ok: false, message: `Emulator konnte nicht gelöscht werden: ${tail(res.output, 300) || "avdmanager meldet einen Fehler."}` };
  }
}
