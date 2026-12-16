import { describe, expect, test } from "bun:test";
import { runOnDevices, type AdbResult } from "../src/adb";

/**
 * A fake adb: it knows several devices and answers a few fixed commands.
 * This checks the whole multi-device path without real phones.
 */
interface FakeDevice {
  serial: string;
  state: string;
  props?: Record<string, string>;
  failCommands?: string[];
}

function fakeAdb(devices: FakeDevice[], delayMs = 40) {
  const log: string[][] = [];
  const known = new Set<string>();

  const runner = async (args: string[]): Promise<AdbResult> => {
    log.push(args);
    await Bun.sleep(delayMs);
    const fail = (stderr: string): AdbResult => ({
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr,
      stdoutBytes: new TextEncoder().encode(stderr),
      durationMs: delayMs,
      timedOut: false,
    });
    const ok = (stdout: string): AdbResult => ({
      ok: true,
      exitCode: 0,
      stdout,
      stderr: "",
      stdoutBytes: new TextEncoder().encode(stdout),
      durationMs: delayMs,
      timedOut: false,
    });

    const cmd = args[0];
    if (cmd === "devices") {
      const lines = devices.map((d) => `${d.serial}\t${d.state}`);
      return ok(`List of devices attached\n${lines.join("\n")}\n`);
    }
    if (cmd === "connect") {
      const address = args[1] ?? "";
      known.add(address);
      return ok(`connected to ${address}`);
    }
    if (cmd === "disconnect") {
      const address = args[1] ?? "";
      return address && known.has(address) ? ok(`disconnected ${address}`) : fail(`error: no such device '${address}'`);
    }

    if (cmd === "-s") {
      const serial = args[1];
      const device = devices.find((d) => d.serial === serial);
      if (!device) return fail(`adb: device '${serial}' not found`);
      if (device.state !== "device") return fail(`adb: device ${device.state}`);
      const rest = args.slice(2).join(" ");
      if (device.failCommands?.some((c) => rest.startsWith(c))) return fail(`Befehl fehlgeschlagen: ${rest}`);

      if (rest === "shell getprop") {
        const lines = Object.entries(device.props ?? {}).map(([k, v]) => `[${k}]: [${v}]`);
        return ok(lines.join("\n") + "\n");
      }
      if (rest === "shell dumpsys battery") return ok("  level: 77\n  status: 2\n  USB powered: true\n");
      if (rest.startsWith("shell echo ")) return ok(rest.slice("shell echo ".length) + "\n");
      if (rest.startsWith("shell pm list packages -d")) return ok("package:com.beispiel.aus\n");
      if (rest === "shell pm list packages") {
        return ok("package:android\npackage:com.beispiel.an\npackage:com.beispiel.aus\n");
      }
      if (rest.startsWith("install ")) {
        return ok("Performing Streamed Install\nSuccess\n");
      }
      if (rest.startsWith("push ")) return ok("1 file pushed, 0 skipped.\n");
      if (rest.startsWith("pull ")) return ok("1 file pulled, 0 skipped.\n");
      if (rest === "exec-out screencap -p") {
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
        return { ok: true, exitCode: 0, stdout: "", stderr: "", stdoutBytes: png, durationMs: delayMs, timedOut: false };
      }
      if (rest.startsWith("reboot")) return ok("");
      if (rest.startsWith("tcpip ")) return ok("restarting in TCP mode port: 5555\n");
      return fail(`unbekannter Befehl: ${rest}`);
    }
    return fail(`unbekannter Befehl: ${args.join(" ")}`);
  };

  return { runner, log };
}

const THREE: FakeDevice[] = [
  { serial: "phone-1", state: "device", props: { "ro.product.model": "Pixel 8", "ro.build.version.release": "15" } },
  { serial: "phone-2", state: "device", props: { "ro.product.model": "Galaxy S23", "ro.build.version.release": "14" } },
  { serial: "phone-3", state: "device", props: { "ro.product.model": "Xiaomi 14", "ro.build.version.release": "14" }, failCommands: ["install"] },
];

describe("fake adb with several devices", () => {
  test("device list shows all three devices", async () => {
    const { runner } = fakeAdb(THREE);
    const res = await runner(["devices", "-l"]);
    expect(res.ok).toBe(true);
    expect(res.stdout).toContain("phone-1\tdevice");
    expect(res.stdout).toContain("phone-3\tdevice");
  });

  test("shell runs on all devices at once", async () => {
    const fake = fakeAdb(THREE, 60);
    const start = performance.now();
    const results = await runOnDevices(["phone-1", "phone-2", "phone-3"], ["shell", "echo hallo"], { runner: fake.runner });
    const elapsed = performance.now() - start;

    expect(results.map((r) => r.serial)).toEqual(["phone-1", "phone-2", "phone-3"]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.map((r) => r.stdout.trim())).toEqual(["hallo", "hallo", "hallo"]);
    expect(elapsed).toBeLessThan(150);
  });

  test("install works on two devices and fails on the third", async () => {
    const fake = fakeAdb(THREE);
    const results = await runOnDevices(["phone-1", "phone-2", "phone-3"], ["install", "-r", "C:\\temp\\app.apk"], {
      runner: fake.runner,
    });
    expect(results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(results[0].stdout).toContain("Success");
    expect(results[2].stderr).toContain("Befehl fehlgeschlagen");
    expect(fake.log[0]).toEqual(["-s", "phone-1", "install", "-r", "C:\\temp\\app.apk"]);
  });

  test("screenshot returns PNG bytes for every device", async () => {
    const fake = fakeAdb(THREE);
    const results = await runOnDevices(["phone-1", "phone-2", "phone-3"], ["exec-out", "screencap", "-p"], {
      runner: fake.runner,
    });
    for (const r of results) {
      expect(r.ok).toBe(true);
      expect(r.stdoutBytes[0]).toBe(0x89);
      expect(r.stdoutBytes[1]).toBe(0x50);
    }
  });

  test("reboot runs once per device with the mode", async () => {
    const fake = fakeAdb(THREE);
    const results = await runOnDevices(["phone-1", "phone-2"], ["reboot", "download"], { runner: fake.runner });
    expect(results.every((r) => r.ok)).toBe(true);
    expect(fake.log).toEqual([
      ["-s", "phone-1", "reboot", "download"],
      ["-s", "phone-2", "reboot", "download"],
    ]);
  });

  test("tcpip and connect use separate adb commands", async () => {
    const fake = fakeAdb(THREE);
    const tcpip = await runOnDevices(["phone-1", "phone-2"], ["tcpip", "5555"], { runner: fake.runner });
    expect(tcpip.every((r) => r.stdout.includes("5555"))).toBe(true);

    const connect = await fake.runner(["connect", "192.168.1.50:5555"]);
    expect(connect.ok).toBe(true);
    const disconnect = await fake.runner(["disconnect", "192.168.1.50:5555"]);
    expect(disconnect.ok).toBe(true);
    const missing = await fake.runner(["disconnect", "192.168.1.99:5555"]);
    expect(missing.ok).toBe(false);
  });

  test("pull uses the same remote path and a different target per device", async () => {
    const fake = fakeAdb(THREE);
    const results = await runOnDevices(
      ["phone-1", "phone-2"],
      (serial) => ["pull", "/sdcard/a.txt", `downloads/${serial}/a.txt`],
      { runner: fake.runner },
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(fake.log[0]).toEqual(["-s", "phone-1", "pull", "/sdcard/a.txt", "downloads/phone-1/a.txt"]);
    expect(fake.log[1]).toEqual(["-s", "phone-2", "pull", "/sdcard/a.txt", "downloads/phone-2/a.txt"]);
  });
});
