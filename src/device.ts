import { runOnDevice, type RunOptions } from "./adb";

export interface BatteryInfo {
  level: number | null;
  status: string | null;
  charging: boolean | null;
}

export interface DeviceSummary {
  model: string | null;
  android: string | null;
  batteryLevel: number | null;
  /** True when Android finished booting (sys.boot_completed = 1). */
  bootCompleted: boolean | null;
  error: string | null;
}

export interface BootProgress {
  booting: boolean;
  percent: number | null;
}

/** Boot progress for emulator cards. Android has no real percent over ADB, so this uses boot stages and time. */
export function bootProgress(
  serial: string,
  state: string,
  bootCompleted: boolean | null,
  firstSeenAt: number,
  now: number,
): BootProgress {
  if (!/^emulator-\d+$/.test(serial) || bootCompleted === true) return { booting: false, percent: null };
  if (!["device", "offline", "authorizing", "unauthorized"].includes(state)) return { booting: false, percent: null };
  const elapsed = Math.max(0, now - firstSeenAt);
  if (state === "device") {
    // adb sees the emulator, but Android is still booting: 55 % to 95 % over 35 seconds.
    return { booting: true, percent: Math.min(95, Math.round(55 + (elapsed / 35000) * 40)) };
  }
  // Kernel/bootloader stage, before adb can talk to Android: 8 % to 50 % over 40 seconds.
  return { booting: true, percent: Math.min(50, Math.round(8 + (elapsed / 40000) * 42)) };
}

export interface DeviceInfo {
  serial: string;
  model: string | null;
  manufacturer: string | null;
  android: string | null;
  sdk: string | null;
  csc: string | null;
  build: string | null;
  serialno: string | null;
  imei: string | null;
  frp: string | null;
  lock: string | null;
  battery: BatteryInfo;
  error: string | null;
}

/** Parse `getprop` output: lines like [key]: [value]. */
export function parseProps(output: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]\s*$/);
    if (m) props[m[1]] = m[2];
  }
  return props;
}

const BATTERY_STATUS: Record<string, string> = {
  "1": "unbekannt",
  "2": "lädt",
  "3": "entlädt",
  "4": "nicht ladend",
  "5": "voll",
};

/** Parse `dumpsys battery` output. */
export function parseBattery(output: string): BatteryInfo {
  const level = output.match(/^\s*level:\s*(\d+)/m);
  const statusNum = output.match(/^\s*status:\s*(\d+)/m);
  const powered =
    /^\s*AC powered:\s*true/m.test(output) ||
    /^\s*USB powered:\s*true/m.test(output) ||
    /^\s*Wireless powered:\s*true/m.test(output);
  const code = statusNum?.[1] ?? null;
  const charging = code === "2" || code === "5" ? true : powered ? true : code ? false : null;
  return {
    level: level ? Number(level[1]) : null,
    status: code ? (BATTERY_STATUS[code] ?? code) : null,
    charging,
  };
}

/** Parse an IMEI from `dumpsys iphonesubinfo` output, if the device shows it. */
export function parseImei(output: string): string | null {
  const m = output.match(/Device ID\s*=\s*([0-9]{14,16})/i);
  return m ? m[1] : null;
}

/** Build a readable FRP state from `settings get global device_provisioned`. */
export function frpState(provisioned: string | null): string | null {
  const v = (provisioned ?? "").trim();
  if (v === "1") return "entsperrt (Gerät eingerichtet)";
  if (v === "0") return "möglicherweise gesperrt (Einrichtung nicht abgeschlossen)";
  return null;
}

/** Build a readable lock state from the verified boot state. */
export function lockState(props: Record<string, string>): string | null {
  const v = props["ro.boot.verifiedbootstate"];
  if (!v) return null;
  if (v === "green") return "Bootloader gesperrt";
  if (v === "orange") return "Bootloader entsperrt";
  if (v === "yellow") return "Bootloader gesperrt (eigener Schlüssel)";
  return `Bootloader: ${v}`;
}

function errorText(res: { stderr: string; stdout: string }): string {
  return (res.stderr || res.stdout || "Gerät antwortet nicht").trim();
}

/** Short info for the device cards. */
export async function getDeviceSummary(serial: string, opts: RunOptions = {}): Promise<DeviceSummary> {
  const [propsRes, batteryRes] = await Promise.all([
    runOnDevice(serial, ["shell", "getprop"], opts),
    runOnDevice(serial, ["shell", "dumpsys", "battery"], opts),
  ]);
  if (!propsRes.ok) {
    return { model: null, android: null, batteryLevel: null, bootCompleted: null, error: errorText(propsRes) };
  }
  const props = parseProps(propsRes.stdout);
  const battery = batteryRes.ok ? parseBattery(batteryRes.stdout) : { level: null, status: null, charging: null };
  return {
    model: props["ro.product.model"] ?? null,
    android: props["ro.build.version.release"] ?? null,
    batteryLevel: battery.level,
    bootCompleted: props["sys.boot_completed"] === "1",
    error: null,
  };
}

/** Full read-only info for one device. */
export async function getDeviceInfo(serial: string, opts: RunOptions = {}): Promise<DeviceInfo> {
  const emptyBattery: BatteryInfo = { level: null, status: null, charging: null };
  const [propsRes, batteryRes, subInfoRes, provisionedRes] = await Promise.all([
    runOnDevice(serial, ["shell", "getprop"], opts),
    runOnDevice(serial, ["shell", "dumpsys", "battery"], opts),
    runOnDevice(serial, ["shell", "dumpsys", "iphonesubinfo"], opts),
    runOnDevice(serial, ["shell", "settings", "get", "global", "device_provisioned"], opts),
  ]);

  if (!propsRes.ok) {
    return {
      serial,
      model: null,
      manufacturer: null,
      android: null,
      sdk: null,
      csc: null,
      build: null,
      serialno: null,
      imei: null,
      frp: null,
      lock: null,
      battery: emptyBattery,
      error: errorText(propsRes),
    };
  }

  const props = parseProps(propsRes.stdout);
  const battery = batteryRes.ok ? parseBattery(batteryRes.stdout) : emptyBattery;
  const imei = subInfoRes.ok ? parseImei(subInfoRes.stdout) : null;
  const provisioned = provisionedRes.ok ? provisionedRes.stdout : null;

  return {
    serial,
    model: props["ro.product.model"] ?? null,
    manufacturer: props["ro.product.manufacturer"] ?? null,
    android: props["ro.build.version.release"] ?? null,
    sdk: props["ro.build.version.sdk"] ?? null,
    csc: props["ro.csc.sales_code"] ?? null,
    build: props["ro.build.display.id"] ?? props["ro.build.id"] ?? null,
    serialno: props["ro.serialno"] ?? props["ro.boot.serialno"] ?? null,
    imei,
    frp: frpState(provisioned),
    lock: lockState(props),
    battery,
    error: null,
  };
}

/** Text report for one device, in the style of a tool log. */
export function formatDeviceInfo(info: DeviceInfo): string {
  const rows: Array<[string, string | null]> = [
    ["Modell", info.model],
    ["Hersteller", info.manufacturer],
    ["Android", info.android ? `${info.android} (SDK ${info.sdk ?? "?"})` : null],
    ["CSC", info.csc],
    ["Build", info.build],
    ["Seriennummer", info.serialno],
    ["IMEI", info.imei ?? "nicht lesbar"],
    ["FRP-Status", info.frp ?? "nicht verfügbar"],
    ["Sperrstatus", info.lock ?? "nicht verfügbar"],
    [
      "Akku",
      info.battery.level === null
        ? null
        : `${info.battery.level} %${info.battery.status ? ` (${info.battery.status})` : ""}`,
    ],
  ];
  const lines: string[] = [];
  for (const [label, value] of rows) {
    if (value === null || value === undefined) continue;
    lines.push(`${label.padEnd(12)}: ${value}`);
  }
  return lines.join("\n");
}
