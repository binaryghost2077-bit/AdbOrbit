/** A running scrcpy process (or a stand-in in tests). */
export interface ScrcpyChild {
  pid: number;
  exited: Promise<number>;
  kill(): void;
  /** Full stderr text. Resolves when the process has ended. */
  stderr(): Promise<string>;
}

export type ScrcpySpawner = (argv: string[]) => ScrcpyChild;

export type ScrcpyStartResult = { ok: true; pid: number; message: string } | { ok: false; message: string; stderr: string };

export interface ScrcpyStopResult {
  ok: boolean;
  message: string;
}

/** One window that AdbOrbit started and that is still open. */
export interface ScrcpyRunning {
  serial: string;
  pid: number;
}

/** Find the scrcpy program: SCRCPY_PATH first, then PATH. */
export function findScrcpy(env: Record<string, string | undefined> = process.env): string {
  const custom = env.SCRCPY_PATH?.trim();
  return custom || "scrcpy";
}

/** scrcpy arguments for one device. */
export function buildScrcpyArgs(serial: string): string[] {
  return ["-s", serial];
}

// The hint for this text (in hints.ts) explains how to install scrcpy.
const MISSING_MSG = "scrcpy wurde nicht gefunden.";

/** Start scrcpy as a child process with its own window. */
export function spawnScrcpy(argv: string[], env: Record<string, string | undefined> = process.env): ScrcpyChild {
  const adb = env.ADB_PATH?.trim();
  let proc;
  try {
    proc = Bun.spawn(argv, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      ...(adb ? { env: { ...process.env, ADB: adb } } : {}),
    });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "ENOENT") throw new Error(MISSING_MSG);
    throw new Error(`scrcpy konnte nicht gestartet werden: ${err instanceof Error ? err.message : String(err)}`);
  }
  const stderr = proc.stderr
    ? new Response(proc.stderr as ReadableStream<Uint8Array>).text()
    : Promise.resolve("");
  return {
    pid: proc.pid,
    exited: proc.exited,
    kill() {
      try {
        proc.kill();
      } catch {
        // The process may have ended already.
      }
    },
    stderr: () => stderr,
  };
}

/**
 * Starts and stops scrcpy windows for devices.
 * Only windows started here are tracked and stopped here.
 */
export class ScrcpyManager {
  private readonly running = new Map<string, { pid: number; child: ScrcpyChild }>();
  private readonly spawner: ScrcpySpawner;
  private readonly exe: string | undefined;
  private readonly settleMs: number;

  constructor(opts: { spawn?: ScrcpySpawner; exe?: string; settleMs?: number } = {}) {
    this.spawner = opts.spawn ?? spawnScrcpy;
    this.exe = opts.exe;
    this.settleMs = opts.settleMs ?? 1500;
  }

  isRunning(serial: string): boolean {
    return this.running.has(serial);
  }

  list(): ScrcpyRunning[] {
    return [...this.running.entries()].map(([serial, entry]) => ({ serial, pid: entry.pid }));
  }

  async start(serial: string): Promise<ScrcpyStartResult> {
    const existing = this.running.get(serial);
    if (existing) {
      return { ok: true, pid: existing.pid, message: `scrcpy läuft schon für ${serial} (PID ${existing.pid}).` };
    }

    const argv = [this.exe ?? findScrcpy(), ...buildScrcpyArgs(serial)];
    let child: ScrcpyChild;
    try {
      child = this.spawner(argv);
    } catch (err) {
      return { ok: false, message: "scrcpy konnte nicht gestartet werden.", stderr: err instanceof Error ? err.message : String(err) };
    }
    this.running.set(serial, { pid: child.pid, child });

    // A window that works stays open. If scrcpy ends right away, it failed.
    const first = await Promise.race([
      child.exited.then((code) => ({ ended: true as const, code })),
      new Promise<{ ended: false }>((resolve) => setTimeout(() => resolve({ ended: false }), this.settleMs)),
    ]);
    if (first.ended) {
      if (this.running.get(serial)?.child === child) this.running.delete(serial);
      const err = (await child.stderr()).trim();
      return {
        ok: false,
        message: `scrcpy wurde sofort beendet (Code ${first.code}).`,
        stderr: err || "Keine Fehlermeldung von scrcpy.",
      };
    }

    // Remove the entry when the user closes the scrcpy window.
    void child.exited.then(() => {
      if (this.running.get(serial)?.child === child) this.running.delete(serial);
    });
    return { ok: true, pid: child.pid, message: `scrcpy läuft für ${serial} (PID ${child.pid}). Schließe das Fenster, um zu beenden.` };
  }

  async stop(serial: string): Promise<ScrcpyStopResult> {
    const entry = this.running.get(serial);
    if (!entry) {
      return { ok: true, message: `scrcpy läuft in AdbOrbit nicht für ${serial}.` };
    }
    this.running.delete(serial);
    entry.child.kill();
    await Promise.race([entry.child.exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
    return { ok: true, message: `scrcpy für ${serial} beendet.` };
  }

  /** Stop all windows that AdbOrbit started. */
  async stopAll(): Promise<Array<{ serial: string } & ScrcpyStopResult>> {
    const serials = [...this.running.keys()];
    return Promise.all(serials.map(async (serial) => ({ serial, ...(await this.stop(serial)) })));
  }
}
