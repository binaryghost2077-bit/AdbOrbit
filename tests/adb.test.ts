import { describe, expect, test } from "bun:test";
import { findAdb, parseDevices, runAdb, runOnDevices, stripBytes, type AdbResult } from "../src/adb";

const SAMPLE = `* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
R58M12345AB            unauthorized transport_id:2
192.168.1.50:5555      offline transport_id:3
HA1ABCDEF              recovery product:foo model:bar device:baz
`;

describe("parseDevices", () => {
  test("reads online, unauthorized, offline and recovery devices", () => {
    const devices = parseDevices(SAMPLE);
    expect(devices.length).toBe(4);
    expect(devices[0]).toEqual({
      serial: "emulator-5554",
      state: "device",
      product: "sdk_gphone64_x86_64",
      model: "sdk_gphone64_x86_64",
      device: "emu64xa",
      transportId: "1",
    });
    expect(devices[1].state).toBe("unauthorized");
    expect(devices[1].model).toBeUndefined();
    expect(devices[2].serial).toBe("192.168.1.50:5555");
    expect(devices[2].state).toBe("offline");
    expect(devices[3].state).toBe("recovery");
    expect(devices[3].product).toBe("foo");
  });

  test("handles an empty device list", () => {
    expect(parseDevices("List of devices attached\n\n")).toEqual([]);
    expect(parseDevices("List of devices attached\r\n\r\n")).toEqual([]);
  });

  test("handles Windows line endings", () => {
    const out = "List of devices attached\r\nABC device product:p model:m device:d transport_id:7\r\n";
    const devices = parseDevices(out);
    expect(devices.length).toBe(1);
    expect(devices[0].transportId).toBe("7");
  });
});

describe("findAdb", () => {
  test("uses ADB_PATH first", () => {
    expect(findAdb({ ADB_PATH: "C:\\tools\\adb.exe" })).toBe("C:\\tools\\adb.exe");
  });
  test("falls back to adb on PATH", () => {
    expect(findAdb({})).toBe("adb");
  });
});

describe("runAdb", () => {
  test("starts adb without a shell and reads the version", async () => {
    const res = await runAdb(["version"], { timeoutMs: 15000 });
    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("Android Debug Bridge");
  });

  test("reports a program that does not exist as an error", async () => {
    const res = await runAdb(["version"], { adbPath: "gibt-es-nicht-adb", timeoutMs: 5000 });
    expect(res.ok).toBe(false);
    expect(res.stderr.length).toBeGreaterThan(0);
  });
});

describe("runOnDevices", () => {
  test("adds -s <serial> and runs all devices at the same time", async () => {
    const calls: string[][] = [];
    const runner = async (args: string[]): Promise<AdbResult> => {
      calls.push(args);
      await Bun.sleep(100);
      const serial = args[1];
      return {
        ok: serial !== "c",
        exitCode: serial === "c" ? 1 : 0,
        stdout: `hallo ${serial}`,
        stderr: serial === "c" ? "fehler" : "",
        stdoutBytes: new Uint8Array([1, 2, 3]),
        durationMs: 100,
        timedOut: false,
      };
    };

    const start = performance.now();
    const results = await runOnDevices(["a", "b", "c"], ["shell", "id"], { runner });
    const elapsed = performance.now() - start;

    expect(results.map((r) => r.serial)).toEqual(["a", "b", "c"]);
    expect(results[0].stdout).toBe("hallo a");
    expect(results[2].ok).toBe(false);
    expect(results[2].stderr).toBe("fehler");
    expect(calls[0]).toEqual(["-s", "a", "shell", "id"]);
    expect(calls[2]).toEqual(["-s", "c", "shell", "id"]);
    // 3 x 100 ms one after another would need at least 300 ms.
    expect(elapsed).toBeLessThan(250);
  });

  test("builds different arguments per device", async () => {
    const calls: string[][] = [];
    const runner = async (args: string[]): Promise<AdbResult> => {
      calls.push(args);
      return { ok: true, exitCode: 0, stdout: "", stderr: "", stdoutBytes: new Uint8Array(), durationMs: 0, timedOut: false };
    };
    await runOnDevices(["x", "y"], (serial) => ["pull", "/sdcard/a.txt", `downloads/${serial}/a.txt`], { runner });
    expect(calls).toEqual([
      ["-s", "x", "pull", "/sdcard/a.txt", "downloads/x/a.txt"],
      ["-s", "y", "pull", "/sdcard/a.txt", "downloads/y/a.txt"],
    ]);
  });

  test("stripBytes removes the binary buffer", () => {
    const res = {
      serial: "a",
      ok: true,
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      stdoutBytes: new Uint8Array([1]),
      durationMs: 1,
      timedOut: false,
    };
    const clean = stripBytes(res);
    expect("stdoutBytes" in clean).toBe(false);
    expect(clean.stdout).toBe("ok");
  });
});
