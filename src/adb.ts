export interface AdbResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutBytes: Uint8Array;
  durationMs: number;
  timedOut: boolean;
}

export interface Device {
  serial: string;
  state: string;
  product?: string;
  model?: string;
  device?: string;
  transportId?: string;
}

export interface DeviceResult extends AdbResult {
  serial: string;
}

export interface RunOptions {
  timeoutMs?: number;
  adbPath?: string;
}

export type AdbRunner = (args: string[], opts?: RunOptions) => Promise<AdbResult>;

const DEFAULT_TIMEOUT_MS = 30000;

/** Find the adb program: ADB_PATH first, then PATH. */
export function findAdb(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ADB_PATH?.trim();
  return custom ? custom : "adb";
}

/** Start adb without a shell and collect the result. */
export async function runAdb(args: string[], opts: RunOptions = {}): Promise<AdbResult> {
  const adb = opts.adbPath ?? findAdb();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = performance.now();

  let proc;
  try {
    proc = Bun.spawn([adb, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (err) {
    return {
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: `adb konnte nicht gestartet werden: ${err instanceof Error ? err.message : String(err)}`,
      stdoutBytes: new Uint8Array(),
      durationMs: Math.round(performance.now() - start),
      timedOut: false,
    };
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // The process may have exited already.
    }
  }, timeoutMs);

  const [outBuf, errBuf, exitCode] = await Promise.all([
    new Response(proc.stdout as ReadableStream<Uint8Array>).arrayBuffer(),
    new Response(proc.stderr as ReadableStream<Uint8Array>).arrayBuffer(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const stdoutBytes = new Uint8Array(outBuf);
  const decoder = new TextDecoder();
  let stderr = decoder.decode(new Uint8Array(errBuf));
  if (timedOut) {
    stderr = `${stderr}\nZeitüberschreitung nach ${timeoutMs} ms`.trim();
  }

  return {
    ok: !timedOut && exitCode === 0,
    exitCode: exitCode ?? null,
    stdout: decoder.decode(stdoutBytes),
    stderr,
    stdoutBytes,
    durationMs: Math.round(performance.now() - start),
    timedOut,
  };
}

/** Run adb for one device: adb -s <serial> <args...>. */
export function runOnDevice(serial: string, args: string[], opts: RunOptions = {}): Promise<AdbResult> {
  return runAdb(["-s", serial, ...args], opts);
}

/** Read the device list from `adb devices -l` output. */
export function parseDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [serial, state, ...attrs] = parts;
    const dev: Device = { serial, state };
    for (const attr of attrs) {
      const i = attr.indexOf(":");
      if (i <= 0) continue;
      const key = attr.slice(0, i);
      const value = attr.slice(i + 1);
      if (key === "product") dev.product = value;
      else if (key === "model") dev.model = value;
      else if (key === "device") dev.device = value;
      else if (key === "transport_id") dev.transportId = value;
    }
    devices.push(dev);
  }
  return devices;
}

/** Ask adb for all connected devices. */
export async function listDevices(opts: RunOptions = {}): Promise<Device[]> {
  const res = await runAdb(["devices", "-l"], { timeoutMs: 20000, ...opts });
  if (!res.ok) {
    throw new Error((res.stderr || res.stdout || "adb devices ist fehlgeschlagen").trim());
  }
  return parseDevices(res.stdout);
}

/**
 * Run one adb command on several devices at the same time.
 * The tool adds `-s <serial>` for each device.
 * `opts.runner` can replace the real adb call (used by tests).
 */
export async function runOnDevices(
  serials: string[],
  args: string[] | ((serial: string) => string[]),
  opts: RunOptions & { runner?: AdbRunner } = {},
): Promise<DeviceResult[]> {
  const runner: AdbRunner = opts.runner ?? ((a, o) => runAdb(a, { ...opts, ...o }));
  const runOpts: RunOptions = { timeoutMs: opts.timeoutMs, adbPath: opts.adbPath };

  return Promise.all(
    serials.map(async (serial) => {
      const extra = typeof args === "function" ? args(serial) : args;
      const res = await runner(["-s", serial, ...extra], runOpts);
      return { serial, ...res };
    }),
  );
}

/** Remove the binary buffer before sending a result as JSON. */
export function stripBytes<T extends AdbResult>(result: T): Omit<T, "stdoutBytes"> {
  const { stdoutBytes: _bytes, ...rest } = result;
  return rest;
}
