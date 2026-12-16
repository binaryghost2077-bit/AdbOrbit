import { describe, expect, test } from "bun:test";
import { ScrcpyManager, buildScrcpyArgs, findScrcpy, spawnScrcpy, type ScrcpyChild } from "../src/scrcpy";

function fakeChild(pid: number, exit: Promise<number>, stderrText = "", onKill?: () => void): ScrcpyChild {
  return {
    pid,
    exited: exit,
    kill() {
      onKill?.();
    },
    stderr: () => Promise.resolve(stderrText),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("scrcpy helpers", () => {
  test("findScrcpy uses SCRCPY_PATH first, then PATH", () => {
    expect(findScrcpy({ SCRCPY_PATH: "D:/tools/scrcpy.exe" })).toBe("D:/tools/scrcpy.exe");
    expect(findScrcpy({ SCRCPY_PATH: "  " })).toBe("scrcpy");
    expect(findScrcpy({})).toBe("scrcpy");
  });

  test("buildScrcpyArgs selects the device", () => {
    expect(buildScrcpyArgs("emulator-5554")).toEqual(["-s", "emulator-5554"]);
  });

  test("spawnScrcpy explains a missing scrcpy program", () => {
    expect(() => spawnScrcpy(["adborbit-no-such-scrcpy-xyz"])).toThrow("scrcpy wurde nicht gefunden");
  });
});

describe("ScrcpyManager", () => {
  test("starts one window per device and does not start a second one", async () => {
    const calls: string[][] = [];
    const never = new Promise<number>(() => {});
    const manager = new ScrcpyManager({
      exe: "scrcpy",
      settleMs: 20,
      spawn: (argv) => {
        calls.push(argv);
        return fakeChild(4200 + calls.length, never);
      },
    });

    const first = await manager.start("emulator-5554");
    expect(first.ok).toBe(true);
    expect(calls).toEqual([["scrcpy", "-s", "emulator-5554"]]);
    expect(manager.isRunning("emulator-5554")).toBe(true);
    expect(manager.list()).toEqual([{ serial: "emulator-5554", pid: 4201 }]);

    const second = await manager.start("emulator-5554");
    expect(second.ok).toBe(true);
    if (second.ok && first.ok) {
      expect(second.message).toContain("läuft schon");
      expect(second.pid).toBe(first.pid);
    }
    expect(calls.length).toBe(1);
  });

  test("reports an error when scrcpy ends right away", async () => {
    const manager = new ScrcpyManager({
      exe: "scrcpy",
      settleMs: 100,
      spawn: () => fakeChild(1, Promise.resolve(1), "ERROR: Could not find any ADB device\n"),
    });
    const result = await manager.start("R58MC3KL5XH");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stderr).toContain("Could not find any ADB device");
      expect(result.message).toContain("sofort beendet");
    }
    expect(manager.isRunning("R58MC3KL5XH")).toBe(false);
  });

  test("reports an error when scrcpy cannot be spawned", async () => {
    const manager = new ScrcpyManager({
      exe: "scrcpy",
      settleMs: 20,
      spawn: () => {
        throw new Error("scrcpy wurde nicht gefunden.");
      },
    });
    const result = await manager.start("emulator-5554");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stderr).toContain("nicht gefunden");
    expect(manager.isRunning("emulator-5554")).toBe(false);
  });

  test("forgets a window that the user closes later", async () => {
    let end: (code: number) => void = () => {};
    const exit = new Promise<number>((resolve) => {
      end = resolve;
    });
    const manager = new ScrcpyManager({ exe: "scrcpy", settleMs: 10, spawn: () => fakeChild(77, exit) });
    const started = await manager.start("emulator-5554");
    expect(started.ok).toBe(true);
    expect(manager.isRunning("emulator-5554")).toBe(true);
    end(0);
    await sleep(10);
    expect(manager.isRunning("emulator-5554")).toBe(false);
  });

  test("stop kills a running window and is harmless when nothing runs", async () => {
    let killed = false;
    let end: (code: number) => void = () => {};
    const exit = new Promise<number>((resolve) => {
      end = resolve;
    });
    const manager = new ScrcpyManager({
      exe: "scrcpy",
      settleMs: 10,
      spawn: () =>
        fakeChild(99, exit, "", () => {
          killed = true;
          end(0);
        }),
    });
    await manager.start("emulator-5554");
    const stopped = await manager.stop("emulator-5554");
    expect(killed).toBe(true);
    expect(stopped.ok).toBe(true);
    expect(stopped.message).toContain("beendet");
    expect(manager.isRunning("emulator-5554")).toBe(false);

    const again = await manager.stop("emulator-5554");
    expect(again.ok).toBe(true);
    expect(again.message).toContain("läuft in AdbOrbit nicht");
  });

  test("stopAll closes every window that AdbOrbit started", async () => {
    const killed: string[] = [];
    let nextPid = 500;
    const manager = new ScrcpyManager({
      exe: "scrcpy",
      settleMs: 10,
      spawn: (argv) => {
        const serial = argv[argv.length - 1];
        let end: (code: number) => void = () => {};
        const exit = new Promise<number>((resolve) => {
          end = resolve;
        });
        return fakeChild(nextPid++, exit, "", () => {
          killed.push(serial);
          end(0);
        });
      },
    });
    await manager.start("emulator-5554");
    await manager.start("RFCN8057MHL");
    expect(manager.list().length).toBe(2);

    const stopped = await manager.stopAll();
    expect(stopped.map((r) => r.serial).sort()).toEqual(["RFCN8057MHL", "emulator-5554"]);
    expect(stopped.every((r) => r.ok)).toBe(true);
    expect(killed.sort()).toEqual(["RFCN8057MHL", "emulator-5554"]);
    expect(manager.list()).toEqual([]);

    expect(await manager.stopAll()).toEqual([]);
  });
});
