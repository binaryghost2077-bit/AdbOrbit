import { randomBytes, randomUUID } from "node:crypto";
import { runAdb } from "./adb";

/**
 * Wireless debugging with QR code (Android 11 and newer).
 * Flow: AdbOrbit shows a QR code with a random service name and password.
 * The phone scans it and advertises `_adb-tls-pairing._tcp` under that name.
 * AdbOrbit finds the service with `adb mdns services` and runs `adb pair <addr> <password>`.
 * Then the phone advertises `_adb-tls-connect._tcp` and AdbOrbit runs `adb connect <addr>`.
 */

export type PairState = "waiting" | "pairing" | "paired" | "connecting" | "connected" | "error" | "timeout" | "cancelled";

export interface PairSession {
  id: string;
  serviceName: string;
  password: string;
  payload: string;
  state: PairState;
  message: string;
  startedAt: string;
  expiresAt: string;
  pairingAddress: string | null;
  connectAddress: string | null;
  device: string | null;
}

export interface MdnsService {
  name: string;
  type: string;
  address: string;
}

export interface AdbExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type AdbExec = (args: string[], timeoutMs: number) => Promise<AdbExecResult>;

const TOKEN_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

function randomToken(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += TOKEN_CHARS[bytes[i] % TOKEN_CHARS.length];
  return out;
}

/** A random service name and password for one QR code, like Android Studio uses. */
export function generateCredentials(): { serviceName: string; password: string } {
  return { serviceName: `studio-${randomToken(10)}`, password: randomToken(12) };
}

/** The text inside the QR code. */
export function pairingPayload(serviceName: string, password: string): string {
  return `WIFI:T:ADB;S:${serviceName};P:${password};;`;
}

/** Read `adb mdns services` output. One line per service: name, type, address. */
export function parseMdnsServices(text: string): MdnsService[] {
  const services: MdnsService[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^list of /i.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const [name, type, address] = parts;
    if (!/:\d+$/.test(address)) continue;
    services.push({ name: name.replace(/\.$/, ""), type: type.replace(/\.$/, ""), address });
  }
  return services;
}

export function isPairActive(session: PairSession): boolean {
  return session.state === "waiting" || session.state === "pairing" || session.state === "paired" || session.state === "connecting";
}

function combine(result: AdbExecResult): string {
  return [result.stdout, result.stderr]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
}

function shortDetail(text: string): string {
  const oneLine = text.replace(/\s*\n\s*/g, " · ").trim();
  return oneLine.length > 200 ? `${oneLine.slice(0, 197)}…` : oneLine;
}

interface InternalSession {
  data: PairSession;
  expiresAtMs: number;
  connectDeadlineMs: number | null;
  triedConnect: Set<string>;
  lastConnectError: string;
}

export interface PairingManagerOptions {
  run?: AdbExec;
  now?: () => number;
  /** How long the QR code waits for the phone to scan it. */
  scanTimeoutMs?: number;
  /** How long to wait for a connect service after pairing. */
  connectTimeoutMs?: number;
  pairTimeoutMs?: number;
}

export class PairingManager {
  private session: InternalSession | null = null;
  private readonly run: AdbExec;
  private readonly now: () => number;
  private readonly scanTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pairTimeoutMs: number;

  constructor(opts: PairingManagerOptions = {}) {
    this.run =
      opts.run ??
      (async (args, timeoutMs) => {
        const r = await runAdb(args, { timeoutMs });
        return { ok: r.ok, stdout: r.stdout, stderr: r.stderr };
      });
    this.now = opts.now ?? (() => Date.now());
    this.scanTimeoutMs = opts.scanTimeoutMs ?? 120_000;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 30_000;
    this.pairTimeoutMs = opts.pairTimeoutMs ?? 20_000;
  }

  /** Start a new pairing session. An older session is cancelled. */
  start(): PairSession {
    if (this.session && isPairActive(this.session.data)) {
      this.session.data.state = "cancelled";
      this.session.data.message = "Abgebrochen, weil ein neuer QR-Code erzeugt wurde.";
    }
    const now = this.now();
    const { serviceName, password } = generateCredentials();
    const data: PairSession = {
      id: randomUUID(),
      serviceName,
      password,
      payload: pairingPayload(serviceName, password),
      state: "waiting",
      message: "Warte auf das Handy: Öffne dort „Mit QR-Code koppeln“ und scanne den QR-Code.",
      startedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.scanTimeoutMs).toISOString(),
      pairingAddress: null,
      connectAddress: null,
      device: null,
    };
    this.session = { data, expiresAtMs: now + this.scanTimeoutMs, connectDeadlineMs: null, triedConnect: new Set(), lastConnectError: "" };
    return { ...data };
  }

  current(): PairSession | null {
    return this.session ? { ...this.session.data } : null;
  }

  cancel(): PairSession | null {
    if (this.session && isPairActive(this.session.data)) {
      this.session.data.state = "cancelled";
      this.session.data.message = "Abgebrochen.";
    }
    return this.current();
  }

  /** Do one step of the pairing flow. Safe to call at any time. */
  async poll(): Promise<PairSession | null> {
    const internal = this.session;
    if (!internal) return null;
    const s = internal.data;
    if (!isPairActive(s)) return { ...s };

    try {
      const now = this.now();
      if (s.state === "waiting") {
        if (now >= internal.expiresAtMs) {
          s.state = "timeout";
          s.message = "Zeit abgelaufen. Klicke auf „QR-Code anzeigen“, um einen neuen Code zu erzeugen.";
          return { ...s };
        }
        const services = await this.mdnsServices();
        const found = services.find(
          (x) => x.type === "_adb-tls-pairing._tcp" && x.name.toLowerCase() === s.serviceName.toLowerCase(),
        );
        if (!found) return { ...s };

        s.pairingAddress = found.address;
        s.state = "pairing";
        s.message = `Handy gefunden (${found.address}). Kopplung läuft …`;
        const res = await this.run(["pair", found.address, s.password], this.pairTimeoutMs);
        const text = combine(res);
        if (res.ok && /successfully paired/i.test(text)) {
          s.device = /\[guid=([^\]]+)\]/i.exec(text)?.[1] ?? null;
          s.state = "paired";
          s.message = "Gekoppelt. Suche die Verbindung zum Handy …";
          internal.connectDeadlineMs = now + this.connectTimeoutMs;
          internal.triedConnect.clear();
          internal.lastConnectError = "";
        } else {
          const detail = shortDetail(text);
          s.state = "error";
          s.message = /wrong password|connection was dropped/i.test(detail)
            ? "Kopplung fehlgeschlagen: Der QR-Code passt nicht zum Handy oder ist abgelaufen. Erzeuge einen neuen QR-Code."
            : `Kopplung fehlgeschlagen: ${detail || "adb pair meldet einen Fehler."}`;
        }
        return { ...s };
      }

      // paired or connecting: wait for the phone's connect service and connect to it.
      const services = await this.mdnsServices();
      const pairingIp = s.pairingAddress ? s.pairingAddress.split(":")[0] : null;
      const candidates = services.filter(
        (x) =>
          x.type === "_adb-tls-connect._tcp" &&
          (pairingIp === null || x.address.startsWith(`${pairingIp}:`)) &&
          !internal.triedConnect.has(x.address),
      );
      for (const c of candidates) {
        internal.triedConnect.add(c.address);
        s.connectAddress = c.address;
        s.state = "connecting";
        s.message = `Verbinde mit ${c.address} …`;
        const res = await this.run(["connect", c.address], 15_000);
        const text = combine(res);
        if (res.ok && /^(already )?connected to /im.test(text)) {
          s.state = "connected";
          s.message = `Verbunden mit ${c.address}. Das Handy steht jetzt in der Geräteliste.`;
          return { ...s };
        }
        internal.lastConnectError = shortDetail(text);
      }
      if (now >= (internal.connectDeadlineMs ?? 0)) {
        s.state = "error";
        s.message = `Verbinden fehlgeschlagen: ${internal.lastConnectError || "Das Handy hat keine Verbindung angeboten."}`;
      }
      return { ...s };
    } catch (err) {
      s.state = "error";
      s.message = `adb-Aufruf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
      return { ...s };
    }
  }

  private async mdnsServices(): Promise<MdnsService[]> {
    const res = await this.run(["mdns", "services"], 5000);
    return parseMdnsServices(`${res.stdout}\n${res.stderr}`);
  }
}
