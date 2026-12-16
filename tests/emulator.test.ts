import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  EmulatorManager,
  SdkmanagerProgressParser,
  androidVersionName,
  chooseDataPartitionGB,
  cpuPercentBetween,
  defaultExec,
  driveRootOf,
  mergeImages,
  estimateEmulatorCount,
  parseAvdConfig,
  planConfiguredEmulators,
  parseCpuCores,
  parseDataPartitionGB,
  parseImagePackage,
  parseRamGB,
  validateAvdSpec,
  parseSdkmanagerProgressLine,
  sdkmanagerProgressText,
  explainEmulatorStartError,
  parseSdkmanagerList,
  type Exec,
  type ExecOptions,
  type ExecResult,
} from "../src/emulator";
import { ProgressTracker, progressStorage } from "../src/progress";
import type { Device } from "../src/adb";

const LIST_OUTPUT = [
  "Loading package information...   \rLoading local repository...        \r",
  "Installed packages:",
  "  Path                                                    | Version | Description                                | Location",
  "  -------                                                 | ------- | -------                                    | -------",
  `  system-images;android-37.0;google_apis_playstore;x86_64 | 8       | Google Play Intel x86_64 Atom System Image | system-images${sep}android-37.0${sep}google_apis_playstore${sep}x86_64`,
  "",
  "Available Packages:",
  "  system-images;android-35;google_apis;x86_64 | 9 | Google APIs Intel x86_64 Atom System Image",
  "  system-images;android-35;google_apis;armeabi-v7a | 9 | Google APIs ARM EABI v7a System Image",
  "  system-images;android-34-ext10;google_apis_playstore;x86_64 | 1 | Google Play Intel x86_64 Atom System Image",
  "  system-images;android-30;aosp_atd;x86_64 | 11 | AOSP ATD Intel x86_64 Atom System Image",
  "  platforms;android-35 | 2 | Android SDK Platform 35",
].join("\r\n");

describe("emulator helpers", () => {
  test("names Android versions", () => {
    expect(androidVersionName("android-35")).toBe("Android 15");
    expect(androidVersionName("android-37.0")).toBe("Android 17");
    expect(androidVersionName("android-21")).toBe("Android 5.0");
    expect(androidVersionName("android-99")).toBe("API 99");
  });

  test("reads system image packages and drops unsupported ones", () => {
    const img = parseImagePackage("system-images;android-35;google_apis;x86_64", false);
    expect(img).toEqual({
      package: "system-images;android-35;google_apis;x86_64",
      api: "android-35",
      tag: "google_apis",
      abi: "x86_64",
      label: "Android 15 · Google APIs · x86_64",
      installed: false,
    });
    expect(parseImagePackage("system-images;android-35;google_apis;armeabi-v7a", false)).toBeNull();
    expect(parseImagePackage("system-images;android-34-ext10;google_apis_playstore;x86_64", false)).toBeNull();
    expect(parseImagePackage("system-images;android-33;android-wear;x86_64", false)).toBeNull();
    expect(parseImagePackage("platforms;android-35", false)).toBeNull();
  });

  test("reads sdkmanager --list output", () => {
    const parsed = parseSdkmanagerList(LIST_OUTPUT);
    expect(parsed.installed).toEqual(["system-images;android-37.0;google_apis_playstore;x86_64"]);
    expect(parsed.available).toContain("system-images;android-35;google_apis;x86_64");
    expect(parsed.available).not.toContain("platforms;android-35");
  });

  test("merges images: installed first, then newest version", () => {
    const parsed = parseSdkmanagerList(LIST_OUTPUT);
    const images = mergeImages(parsed.installed, parsed.available);
    expect(images.map((i) => i.package)).toEqual([
      "system-images;android-37.0;google_apis_playstore;x86_64",
      "system-images;android-35;google_apis;x86_64",
      "system-images;android-30;aosp_atd;x86_64",
    ]);
    expect(images[0].installed).toBe(true);
    expect(images[1].installed).toBe(false);
    expect(images[2].label).toBe("Android 11 · AOSP ATD (leicht) · x86_64");
  });

  test("chooses a data partition size that fits the disk", () => {
    expect(chooseDataPartitionGB(312)).toBe(6);
    expect(chooseDataPartitionGB(12)).toBe(6);
    expect(chooseDataPartitionGB(9)).toBe(6);
    expect(chooseDataPartitionGB(8.9)).toBeNull();
    expect(chooseDataPartitionGB(6.6)).toBeNull();
    expect(chooseDataPartitionGB(5)).toBeNull();
    expect(chooseDataPartitionGB(1)).toBeNull();
  });

  test("finds the drive root of a path", () => {
    if (process.platform === "win32") {
      expect(driveRootOf("D:/Android/avd/Demo.avd")).toBe("D:\\");
      expect(driveRootOf("C:\\Users\\x\\.android\\avd")).toBe("C:\\");
    } else {
      expect(driveRootOf("/home/x/.android/avd")).toBe("/");
    }
  });

  test("reads the data partition size from a config.ini", () => {
    expect(parseDataPartitionGB("disk.dataPartition.size=4G")).toBe(4);
    expect(parseDataPartitionGB("disk.dataPartition.size = 6442450944")).toBe(6);
    expect(parseDataPartitionGB("disk.dataPartition.size = 1.5G")).toBe(1.5);
    expect(parseDataPartitionGB("disk.dataPartition.size=8GB")).toBe(8);
    expect(parseDataPartitionGB("disk.dataPartition.path = <temp>")).toBeNull();
    expect(parseDataPartitionGB("abi.type=x86_64")).toBeNull();
  });

  test("reads cores and RAM from a config.ini", () => {
    expect(parseCpuCores("hw.cpu.ncore=6")).toBe(6);
    expect(parseCpuCores("hw.cpu.ncore = 0")).toBeNull();
    expect(parseCpuCores("hw.cpu.ncore=4.5")).toBeNull();
    expect(parseCpuCores("abi.type=x86_64")).toBeNull();
    expect(parseRamGB("hw.ramSize=2G")).toBe(2);
    expect(parseRamGB("hw.ramSize=2048")).toBe(2);
    expect(parseRamGB("hw.ramSize=4096M")).toBe(4);
    expect(parseRamGB("hw.ramSize=1536M")).toBe(1.5);
    expect(parseRamGB("hw.ramSize=4GB")).toBe(4);
    expect(parseRamGB("abi.type=x86_64")).toBeNull();
  });

  test("calculates CPU load from two probe samples", () => {
    expect(cpuPercentBetween({ idleMs: 0, totalMs: 0, freeRamGB: 4 }, { idleMs: 250, totalMs: 1000, freeRamGB: 4 })).toBe(75);
    expect(cpuPercentBetween({ idleMs: 500, totalMs: 1000, freeRamGB: 4 }, { idleMs: 900, totalMs: 2000, freeRamGB: 4 })).toBe(60);
    expect(cpuPercentBetween({ idleMs: 0, totalMs: 100, freeRamGB: 4 }, { idleMs: 0, totalMs: 100, freeRamGB: 4 })).toBe(0);
  });

  test("validates emulator cores, RAM and storage", () => {
    expect(validateAvdSpec({})).toEqual({ ok: true, spec: { cores: 4, ramGB: 4, storageGB: 6 } });
    expect(validateAvdSpec({ cores: "8", ramGB: 16, storageGB: 32 })).toEqual({
      ok: true,
      spec: { cores: 8, ramGB: 16, storageGB: 32 },
    });
    expect(validateAvdSpec({ cores: 0 }).ok).toBe(false);
    const half = validateAvdSpec({ cores: 2.5 });
    expect(half.ok ? "" : half.message).toContain("ganze Zahl");
    const tooMuchRam = validateAvdSpec({ ramGB: 128 });
    expect(tooMuchRam.ok ? "" : tooMuchRam.message).toContain("zwischen 1 und 64");
    const tooSmallStorage = validateAvdSpec({ storageGB: 4 });
    expect(tooSmallStorage.ok ? "" : tooSmallStorage.message).toContain("zwischen 6 und 256");
  });

  test("estimates how many emulators can run at the same time", () => {
    const host = { cores: 16, totalRamGB: 32, freeRamGB: 20 };
    const spec = { cores: 4, ramGB: 4, storageGB: 6 };
    const cpuLimit = estimateEmulatorCount(host, spec, 120, "E:", { configured: 2, running: 1 });
    expect(cpuLimit).toMatchObject({
      reservedCores: 2,
      usableCores: 14,
      reservedRamGB: 8,
      usableRamGB: 24,
      byCpu: 3,
      byRam: 6,
      diskPerEmulatorGB: 9,
      byDisk: 13,
      maxEmulators: 3,
      bottleneck: "cpu",
      configured: 2,
      running: 1,
    });
    const ramLimit = estimateEmulatorCount(
      { cores: 16, totalRamGB: 16, freeRamGB: 8 },
      { cores: 2, ramGB: 4, storageGB: 6 },
      100,
      "E:",
      { configured: 1, running: 0 },
    );
    expect(ramLimit).toMatchObject({ usableRamGB: 12, byCpu: 7, byRam: 3, maxEmulators: 3, bottleneck: "ram" });
    const diskLimit = estimateEmulatorCount({ cores: 16, totalRamGB: 32, freeRamGB: 20 }, spec, 20, "D:", {
      configured: 1,
      running: 0,
    });
    expect(diskLimit).toMatchObject({ byDisk: 2, maxEmulators: 2, bottleneck: "storage" });
  });

  test("plans which configured emulators can run together", () => {
    const host = { cores: 8, totalRamGB: 16, freeRamGB: 8 }; // 6 usable cores, 12 GB usable RAM
    const drives = [
      { root: "D:\\", label: "D:", freeGB: 100 },
      { root: "E:\\", label: "E:", freeGB: 2 },
    ];
    const avd = (name: string, path: string, extra: Record<string, unknown> = {}) => ({
      name,
      cores: 2,
      ramGB: 2,
      storageGB: 6,
      path,
      running: false,
      starting: false,
      ...extra,
    });
    const plan = planConfiguredEmulators(
      [
        avd("A", "D:/avd/A.avd", { running: true }),
        avd("B", "D:/avd/B.avd"),
        avd("C", "D:/avd/C.avd"),
        avd("D", "D:/avd/D.avd"),
        avd("E", "E:/avd/E.avd"),
      ],
      host,
      drives,
    );
    expect(plan.selected).toEqual(["A", "B", "C"]);
    expect(plan).toMatchObject({ totalCores: 6, totalRamGB: 6, totalStorageGB: 18 });
    const skippedCpu = plan.items.find((i) => i.name === "D")!;
    expect(skippedCpu.selected).toBe(false);
    expect(skippedCpu.reason).toContain("CPU");
    const skippedDisk = plan.items.find((i) => i.name === "E")!;
    expect(skippedDisk).toMatchObject({ selected: false, diskNeedGB: 7.2 });
    expect(skippedDisk.reason).toContain("Zu wenig Speicherplatz");

    // Exact choice: two light emulators beat one heavy emulator with the same count of one.
    const lightAvd = (name: string, cores: number, ramGB: number) => ({
      name,
      cores,
      ramGB,
      storageGB: 6,
      path: "D:/avd/X.avd",
      running: false,
      starting: false,
    });
    const trap = planConfiguredEmulators(
      [lightAvd("Schwer", 1, 4), lightAvd("Leicht1", 3, 1), lightAvd("Leicht2", 3, 1)],
      { cores: 8, totalRamGB: 8, freeRamGB: 4 }, // 6 usable cores, 4 GB usable RAM
      [{ root: "D:\\", label: "D:", freeGB: 100 }],
    );
    expect(trap.selected).toEqual(["Leicht1", "Leicht2"]);
    expect(trap.totalCores).toBe(6);
    expect(trap.totalRamGB).toBe(2);

    // The same simple selection works for a large list of emulators.
    const many = Array.from({ length: 20 }, (_, i) => lightAvd(`E${i}`, 2, 2));
    const large = planConfiguredEmulators(many, { cores: 8, totalRamGB: 32, freeRamGB: 20 }, [
      { root: "D:\\", label: "D:", freeGB: 500 },
    ]);
    expect(large.selected).toEqual(["E0", "E1", "E2"]);
    expect(large.totalCores).toBe(6);
    expect(large.totalRamGB).toBe(6);
  });

  test("explains emulator start errors", () => {
    const log = [
      "INFO         | Checking system compatibility:",
      "FATAL        | Not enough space to create userdata partition. Available: 6605.89 MB at C:\\Users\\x\\.android\\avd\\Demo.avd, need 7372.80 MB.",
    ].join("\r\n");
    const msg = explainEmulatorStartError(log);
    expect(msg).toContain("Auf C: ist zu wenig frei");
    expect(msg).toContain("6.5 GB");
    expect(msg).toContain("7.2 GB");
    expect(explainEmulatorStartError("ERROR | something broke")).toContain("Der Emulator meldet: something broke");
    expect(explainEmulatorStartError("Der Emulator wurde sofort beendet.")).toContain("sofort beendet");
  });

  test("reads sdkmanager progress lines", () => {
    expect(parseSdkmanagerProgressLine("[=====     ] 33% Downloading platform-35_r02.zip...   ")).toEqual({
      percent: 33,
      label: "Downloading platform-35_r02.zip...",
    });
    expect(parseSdkmanagerProgressLine("Accept? (y/N): [===       ] 10% Installing Android SDK Platform 35")).toEqual({
      percent: 10,
      label: "Installing Android SDK Platform 35",
    });
    expect(parseSdkmanagerProgressLine("WARNING: something")).toBeNull();

    // A progress line can be split across chunks; \\r and \\r\\n both end a line.
    const parser = new SdkmanagerProgressParser();
    const events = [
      ...parser.feed("Loading package information...\r[==      ] 12% Fetch remote repository...   \r"),
      ...parser.feed("Accept? (y/N): [====    ] 20% Downloading platform-35_r02.zip...\r[="),
      ...parser.feed("===     ] 33% Unzipping... android-35/a\r[=======================================] 100% Unzipping... android-35/z\r\n"),
      ...parser.flush(),
    ];
    expect(events).toEqual([
      { percent: 12, label: "Fetch remote repository..." },
      { percent: 20, label: "Downloading platform-35_r02.zip..." },
      { percent: 33, label: "Unzipping... android-35/a" },
      { percent: 100, label: "Unzipping... android-35/z" },
    ]);
  });

  test("writes sdkmanager progress in German", () => {
    expect(sdkmanagerProgressText("Downloading platform-35_r02.zip...")).toBe("Lade platform-35_r02.zip …");
    expect(sdkmanagerProgressText("Unzipping... android-35/data/res/v")).toBe("Entpacke Dateien …");
    expect(sdkmanagerProgressText("Installing Android SDK Platform 35")).toBe("Installiere Android SDK Platform 35 …");
    expect(sdkmanagerProgressText("Fetch remote repository...")).toBe("Bereite Download vor …");
  });

  test("streams process output while the command runs", async () => {
    const script = 'process.stdout.write("eins\\n"); setTimeout(() => { process.stdout.write("zwei\\n"); process.exit(0); }, 60);';
    const seen: string[] = [];
    const res = await defaultExec([process.execPath, "-e", script], { onOutput: (chunk) => seen.push(chunk) });
    expect(res.ok).toBe(true);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.join("")).toContain("eins");
    expect(seen.join("")).toContain("zwei");
    expect(res.output).toContain("eins");
    expect(res.output).toContain("zwei");
  });

  test("reads an AVD config.ini", () => {
    const config = [
      "AvdId=Demo",
      "abi.type=x86_64",
      "tag.id=google_apis_playstore",
      "target=android-37.0",
      "image.sysdir.1=system-images\\android-37.0\\google_apis_playstore\\x86_64\\",
    ].join("\r\n");
    const avd = parseAvdConfig("Demo", config, "emulator-5554");
    expect(avd).toEqual({
      name: "Demo",
      path: "",
      target: "android-37.0",
      package: "system-images;android-37.0;google_apis_playstore;x86_64",
      label: "Android 17 · Google Play · x86_64",
      cores: 4,
      ramGB: 4,
      storageGB: 6,
      running: true,
      serial: "emulator-5554",
      starting: false,
      adbState: null,
      startedAt: null,
    });
  });
});

interface Workspace {
  base: string;
  sdk: string;
  avdHome: string;
  cleanup: () => Promise<void>;
}

async function makeWorkspace(): Promise<Workspace> {
  const base = await mkdtemp(join(tmpdir(), "adborbit-emu-test-"));
  const sdk = join(base, "sdk");
  const avdHome = join(base, "avd");
  await mkdir(join(sdk, "emulator"), { recursive: true });
  await mkdir(join(sdk, "cmdline-tools", "latest", "bin"), { recursive: true });
  await mkdir(join(sdk, "system-images", "android-37.0", "google_apis_playstore", "x86_64"), { recursive: true });
  await writeFile(join(sdk, "emulator", "emulator.exe"), "");
  await writeFile(join(sdk, "cmdline-tools", "latest", "bin", "sdkmanager.bat"), "");
  await writeFile(join(sdk, "cmdline-tools", "latest", "bin", "avdmanager.bat"), "");
  await mkdir(join(avdHome, "Demo.avd"), { recursive: true });
  await writeFile(join(avdHome, "Demo.ini"), `path=${join(avdHome, "Demo.avd")}\r\n`);
  await writeFile(
    join(avdHome, "Demo.avd", "config.ini"),
    "target=android-37.0\r\nabi.type=x86_64\r\ntag.id=google_apis_playstore\r\nimage.sysdir.1=system-images\\android-37.0\\google_apis_playstore\\x86_64\\\r\n",
  );
  return { base, sdk, avdHome, cleanup: () => rm(base, { recursive: true, force: true }) };
}

type Handler = (argv: string[], opts?: ExecOptions) => ExecResult | undefined | Promise<ExecResult | undefined>;

function makeExec(handler: Handler) {
  const calls: Array<{ argv: string[]; opts?: ExecOptions }> = [];
  const exec: Exec = async (argv, opts) => {
    calls.push({ argv, opts });
    const result = await handler(argv, opts);
    if (result) return result;
    return { ok: false, exitCode: 1, output: `unerwarteter Aufruf: ${argv.join(" ")}` };
  };
  return { exec, calls };
}

const ok = (output = ""): ExecResult => ({ ok: true, exitCode: 0, output });

/** The Windows start script writes its result and the emulator logs to files given in the script. */
function scriptFile(script: string, variable: "out" | "err" | "res"): string | null {
  return new RegExp(`\\$${variable} = '([^']+)'`).exec(script)?.[1] ?? null;
}

function emulatorStarted(argv: string[], pid = 4321): ExecResult | undefined {
  if (argv[0] !== "powershell.exe") return undefined;
  const res = scriptFile(argv[argv.length - 1], "res");
  if (res) writeFileSync(res, `PID=${pid}\r\n`);
  return ok();
}

function device(serial: string, state = "device"): Device {
  return { serial, state };
}

describe("EmulatorManager", () => {
  test("lists AVDs, running state and images", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec } = makeExec((argv) => {
        if (argv.includes("--list")) return ok(LIST_OUTPUT);
        return undefined;
      });
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [device("emulator-5554"), device("RFCN8057MHL")],
        adbOn: async (serial) => ({ ok: serial === "emulator-5554", stdout: "Demo\r\nOK\r\n", stderr: "" }),
      });
      const info = await manager.info();
      expect(info.sdk).toMatchObject({ root: ws.sdk, exists: true, emulator: true, tools: true });
      expect(info.avds).toEqual([
        {
          name: "Demo",
          path: join(ws.avdHome, "Demo.avd"),
          target: "android-37.0",
          package: "system-images;android-37.0;google_apis_playstore;x86_64",
          label: "Android 17 · Google Play · x86_64",
          cores: 4,
          ramGB: 4,
          storageGB: 6,
          running: true,
          serial: "emulator-5554",
          starting: false,
          adbState: "device",
          startedAt: null,
        },
      ]);
      expect(info.images.length).toBe(3);
      expect(info.images[0]).toMatchObject({ installed: true, api: "android-37.0" });
      expect(info.images.map((i) => i.package)).toContain("system-images;android-35;google_apis;x86_64");
    } finally {
      await ws.cleanup();
    }
  });

  test("starts a stopped AVD and leaves a running one alone", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec, calls } = makeExec((argv) => emulatorStarted(argv));
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [],
        freeSpace: () => 100,
      });
      const started = await manager.startAvd("Demo");
      expect(started.ok).toBe(true);
      expect(started.message).toContain("PID 4321");
      expect(calls[0].opts?.ignoreOutput).toBe(true);
      const script = calls[0].argv[calls[0].argv.length - 1];
      expect(script).toContain("-avd");
      expect(script).toContain("Start-Process");

      const missing = await manager.startAvd("GibtEsNicht");
      expect(missing.ok).toBe(false);
      expect(missing.message).toContain("gibt es nicht");

      const running = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [device("emulator-5554")],
        adbOn: async () => ({ ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" }),
      });
      const before = calls.length;
      const again = await running.startAvd("Demo");
      expect(again.ok).toBe(true);
      expect(again.message).toContain("läuft schon (emulator-5554)");
      expect(calls.length).toBe(before);
    } finally {
      await ws.cleanup();
    }
  });

  test("refuses to start a new AVD when disk space is too low", async () => {
    const ws = await makeWorkspace();
    try {
      const cfgPath = join(ws.avdHome, "Demo.avd", "config.ini");
      await writeFile(cfgPath, `${await readFile(cfgPath, "utf8")}disk.dataPartition.size=6G\r\n`);
      let launched = false;
      const { exec } = makeExec((argv) => {
        if (argv[0] === "powershell.exe") {
          launched = true;
          return emulatorStarted(argv);
        }
        return undefined;
      });
      const low = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [],
        freeSpace: () => 6.6,
      });
      const refused = await low.startAvd("Demo");
      expect(refused.ok).toBe(false);
      expect(refused.message).toContain("kann nicht starten");
      expect(refused.message).toContain("nur 6.6 GB frei");
      expect(refused.message).toContain("7.2 GB");
      expect(launched).toBe(false);

      // A larger data partition in the config needs more space.
      await writeFile(cfgPath, (await readFile(cfgPath, "utf8")).replace("disk.dataPartition.size=6G", "disk.dataPartition.size=8G"));
      const low8 = await low.startAvd("Demo");
      expect(low8.message).toContain("9.6 GB");

      // The check also applies to an AVD that already has user data.
      const ws2 = await makeWorkspace();
      try {
        const cfg2 = join(ws2.avdHome, "Demo.avd", "config.ini");
        await writeFile(cfg2, `${await readFile(cfg2, "utf8")}disk.dataPartition.size=6G\r\n`);
        await writeFile(join(ws2.avdHome, "Demo.avd", "userdata-qemu.img"), "");
        const refused2 = await new EmulatorManager({
          env: { ADBORBIT_SDK_ROOT: ws2.sdk, ANDROID_AVD_HOME: ws2.avdHome },
          exec,
          devices: async () => [],
          freeSpace: () => 6.6,
        }).startAvd("Demo");
        expect(refused2.ok).toBe(false);
        expect(refused2.message).toContain("nur 6.6 GB frei");
      } finally {
        await ws2.cleanup();
      }

      // Enough space: the emulator starts.
      const okManager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [],
        freeSpace: () => 100,
      });
      expect((await okManager.startAvd("Demo")).ok).toBe(true);
    } finally {
      await ws.cleanup();
    }
  });

  test("reports the real emulator error when it stops at once", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec } = makeExec((argv) => {
        if (argv[0] !== "powershell.exe") return undefined;
        const script = argv[argv.length - 1];
        const err = scriptFile(script, "err");
        const res = scriptFile(script, "res");
        if (err) {
          writeFileSync(
            err,
            "FATAL        | Not enough space to create userdata partition. Available: 6605.89 MB at C:\\Users\\x\\.android\\avd\\Demo.avd, need 7372.80 MB.\r\n",
          );
        }
        if (res) writeFileSync(res, "EXITED\r\n");
        return { ok: false, exitCode: 1, output: "" };
      });
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [],
        freeSpace: () => 100,
      });
      const failed = await manager.startAvd("Demo");
      expect(failed.ok).toBe(false);
      expect(failed.message).toContain("Emulator konnte nicht gestartet werden");
      expect(failed.message).toContain("Auf C: ist zu wenig frei");
      expect(failed.message).toContain("6.5 GB");
      expect(failed.message).toContain("7.2 GB");
      expect(await manager.listAvds().then((a) => a[0].starting)).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });

  test("shows boot progress for a started AVD: adb state and start time", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec } = makeExec((argv) => emulatorStarted(argv));
      let devices: Device[] = [];
      let pidAlive = true;
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => devices,
        adbOn: async () => ({ ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" }),
        freeSpace: () => 100,
        pidAlive: () => pidAlive,
        now: () => 5000,
      });
      const find = async () => (await manager.listAvds()).find((a) => a.name === "Demo")!;
      expect(await find()).toMatchObject({ running: false, starting: false, adbState: null, startedAt: null });

      // Started, but adb does not list it yet.
      expect((await manager.startAvd("Demo")).ok).toBe(true);
      expect(await find()).toMatchObject({ running: false, starting: true, serial: null, adbState: null, startedAt: 5000 });

      // Not yet in adb: deleting is refused and stopping says that it is still starting.
      expect((await manager.deleteAvd("Demo")).message).toContain("startet noch");
      expect((await manager.stopAvd("Demo")).message).toContain("startet noch");

      // adb lists it as offline: still starting, with the adb state and the start time.
      devices = [device("emulator-5554", "offline")];
      expect(await find()).toMatchObject({
        running: false,
        starting: true,
        serial: "emulator-5554",
        adbState: "offline",
        startedAt: 5000,
      });
      expect((await manager.deleteAvd("Demo")).message).toContain("startet noch");

      // adb reports "device": the emulator is running, no longer starting.
      devices = [device("emulator-5554")];
      expect(await find()).toMatchObject({
        running: true,
        starting: false,
        serial: "emulator-5554",
        adbState: "device",
        startedAt: null,
      });

      // An offline emulator that AdbOrbit did not start cannot be matched to an AVD: the AVD stays "aus".
      devices = [device("emulator-5554", "offline")];
      expect(await find()).toMatchObject({ running: false, starting: false, serial: null, adbState: null, startedAt: null });

      // A start that never reaches adb stops being "starting" when the process is gone.
      devices = [];
      await manager.startAvd("Demo");
      expect((await find()).starting).toBe(true);
      pidAlive = false;
      expect((await find()).starting).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });

  test("load test starts a stopped emulator, measures CPU and RAM, and stops it again", async () => {
    const ws = await makeWorkspace();
    try {
      let phase: "stopped" | "offline" | "device" = "stopped";
      let alive = false;
      let polls = 0;
      let killCalls = 0;
      const { exec } = makeExec((argv) => {
        if (argv[0] === "powershell.exe") {
          alive = true;
          phase = "offline";
          return emulatorStarted(argv);
        }
        return undefined;
      });
      let probeCalls = 0;
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        freeSpace: () => 100,
        pidAlive: () => alive,
        devices: async () => {
          if (phase === "offline") {
            polls++;
            if (polls >= 2) phase = "device";
          }
          if (phase === "device") return [device("emulator-5554")];
          if (phase === "offline") return [device("emulator-5554", "offline")];
          return [];
        },
        adbOn: async (_serial, args) => {
          if (args[0] === "emu" && args[1] === "avd") return { ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" };
          if (args[0] === "shell" && args[1] === "getprop") return { ok: true, stdout: "1\r\n", stderr: "" };
          if (args[0] === "emu" && args[1] === "kill") {
            killCalls++;
            phase = "stopped";
            alive = false;
            return { ok: true, stdout: "OK\r\n", stderr: "" };
          }
          return { ok: false, stdout: "", stderr: "" };
        },
        loadProbe: () => {
          probeCalls++;
          if (probeCalls === 1) return { idleMs: 0, totalMs: 0, freeRamGB: 10 };
          if (probeCalls === 2) return { idleMs: 500, totalMs: 2000, freeRamGB: 10 };
          if (probeCalls === 3) return { idleMs: 500, totalMs: 2000, freeRamGB: 10 };
          return { idleMs: 500 + (probeCalls - 3) * 250, totalMs: 2000 + (probeCalls - 3) * 2000, freeRamGB: 8 };
        },
        loadTiming: { bootTimeoutMs: 1500, pollMs: 2, settleMs: 2, baselineMs: 2, sampleMs: 2, measureMs: 6 },
        loadTestsFile: join(ws.base, "loadtests.json"),
      });
      const tracker = new ProgressTracker("load-progress");
      const result = await progressStorage.run(tracker, () => manager.loadTest("Demo"));
      expect(result.ok).toBe(true);
      expect(result.name).toBe("Demo");
      expect(result.serial).toBe("emulator-5554");
      expect(result.bootMs).not.toBeNull();
      expect(result.baselineCpuPercent).toBe(75);
      expect(result.loadCpuPercent).toBe(87.5);
      expect(result.cpuImpactPercent).toBe(12.5);
      expect(result.baselineFreeRamGB).toBe(10);
      expect(result.loadFreeRamGB).toBe(8);
      expect(result.ramUsedGB).toBe(2);
      expect(result.stopped).toBe(true);
      expect(result.spec).toEqual({ cores: 4, ramGB: 4, storageGB: 6 });
      expect(result.message).toContain("Emulator wieder gestoppt");
      expect(result.message).toContain("Ergebnis gespeichert");
      expect(result.finishedAt).not.toBeNull();
      const history = await manager.loadTestHistory();
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        name: "Demo",
        serial: "emulator-5554",
        bootMs: result.bootMs,
        measureMs: result.measureMs,
        cpuImpactPercent: 12.5,
        ramUsedGB: 2,
        spec: { cores: 4, ramGB: 4, storageGB: 6 },
      });
      expect(killCalls).toBe(1);
      const info = await manager.info();
      expect(info.avds[0]).toMatchObject({ name: "Demo", running: false, starting: false });
      const messages = tracker.snapshot().events.map((e) => e.message).join("\n");
      expect(messages).toContain("Messe CPU und RAM");
      expect(messages).toContain("Stoppe Emulator");
    } finally {
      await ws.cleanup();
    }
  });

  test("load test refuses a running emulator", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec, calls } = makeExec(() => undefined);
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [device("emulator-5554")],
        adbOn: async () => ({ ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" }),
      });
      const result = await manager.loadTest("Demo");
      expect(result.ok).toBe(false);
      expect(result.message).toContain("läuft schon");
      expect(calls.length).toBe(0);
    } finally {
      await ws.cleanup();
    }
  });

  test("load test stops the emulator even when boot does not finish", async () => {
    const ws = await makeWorkspace();
    try {
      let phase: "stopped" | "device" = "stopped";
      let alive = false;
      let killCalls = 0;
      const { exec } = makeExec((argv) => {
        if (argv[0] === "powershell.exe") {
          alive = true;
          phase = "device";
          return emulatorStarted(argv);
        }
        return undefined;
      });
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        freeSpace: () => 100,
        pidAlive: () => alive,
        devices: async () => (phase === "device" ? [device("emulator-5554")] : []),
        adbOn: async (_serial, args) => {
          if (args[0] === "emu" && args[1] === "avd") return { ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" };
          if (args[0] === "shell" && args[1] === "getprop") return { ok: true, stdout: "0\r\n", stderr: "" };
          if (args[0] === "emu" && args[1] === "kill") {
            killCalls++;
            phase = "stopped";
            alive = false;
            return { ok: true, stdout: "OK\r\n", stderr: "" };
          }
          return { ok: false, stdout: "", stderr: "" };
        },
        loadTiming: { bootTimeoutMs: 30, pollMs: 2, settleMs: 2, baselineMs: 2, sampleMs: 2, measureMs: 2 },
        loadTestsFile: join(ws.base, "loadtests.json"),
      });
      const result = await manager.loadTest("Demo");
      expect(result.ok).toBe(false);
      expect(result.message).toContain("nicht fertig gebootet");
      expect(result.finishedAt).toBeNull();
      expect(await manager.loadTestHistory()).toHaveLength(0);
      expect(result.stopped).toBe(true);
      expect(killCalls).toBe(1);
      const info = await manager.info();
      expect(info.avds[0]).toMatchObject({ name: "Demo", running: false, starting: false });
    } finally {
      await ws.cleanup();
    }
  });

  test("stops a running emulator and reports when none runs", async () => {
    const ws = await makeWorkspace();
    try {
      let running = true;
      const adbCalls: string[][] = [];
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec: makeExec(() => undefined).exec,
        devices: async () => (running ? [device("emulator-5554")] : []),
        adbOn: async (_serial, args) => {
          adbCalls.push(args);
          if (args[0] === "emu" && args[1] === "avd") return { ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" };
          running = false;
          return { ok: true, stdout: "OK\r\n", stderr: "" };
        },
      });
      const stopped = await manager.stopAvd("Demo");
      expect(stopped.ok).toBe(true);
      expect(stopped.message).toContain("beendet");
      expect(adbCalls.at(-1)).toEqual(["emu", "kill"]);

      const again = await manager.stopAvd("Demo");
      expect(again.ok).toBe(true);
      expect(again.message).toContain("läuft gerade nicht");
    } finally {
      await ws.cleanup();
    }
  });

  test("creates an AVD only for installed images", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec, calls } = makeExec(async (argv, opts) => {
        if (argv[0].endsWith("avdmanager.bat") && argv[1] === "create") {
          expect(opts?.stdin).toBe("no\n");
          expect(opts?.env?.ANDROID_SDK_ROOT).toBe(ws.sdk);
          await mkdir(join(ws.avdHome, "Neu.avd"), { recursive: true });
          await writeFile(join(ws.avdHome, "Neu.avd", "config.ini"), "abi.type=x86_64\r\ndisk.dataPartition.size=10G\r\nhw.ramSize=2G\r\n");
          await writeFile(join(ws.avdHome, "Neu.ini"), `path=${join(ws.avdHome, "Neu.avd")}\r\n`);
          return ok("Loading local repository...\r\n");
        }
        return undefined;
      });
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        freeSpace: () => 100,
      });

      expect((await manager.createAvd("bad name!", "system-images;android-37.0;google_apis_playstore;x86_64")).ok).toBe(false);
      expect((await manager.createAvd("Neu", "system-images;android-35;google_apis;armeabi-v7a")).message).toContain("Ungültiges Systemabbild");
      expect((await manager.createAvd("Neu", "system-images;android-35;google_apis;x86_64")).message).toContain("noch nicht installiert");
      expect((await manager.createAvd("Demo", "system-images;android-37.0;google_apis_playstore;x86_64")).message).toContain("gibt es schon");

      const created = await manager.createAvd("Neu", "system-images;android-37.0;google_apis_playstore;x86_64");
      expect(created.ok).toBe(true);
      expect(created.message).toContain("erstellt");
      const cfg = await readFile(join(ws.avdHome, "Neu.avd", "config.ini"), "utf8");
      expect(cfg).toContain("disk.dataPartition.size=6G");
      expect(cfg).toContain("hw.ramSize=4G");
      expect(cfg).toContain("hw.cpu.ncore=4");

      const full = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        freeSpace: () => 4.2,
      });
      const noSpace = await full.createAvd("Voll", "system-images;android-37.0;google_apis_playstore;x86_64");
      expect(noSpace.ok).toBe(false);
      expect(noSpace.message).toContain("Zu wenig freier Speicher");
      expect(noSpace.message).toContain("4.2 GB");
      expect(noSpace.message).toContain("etwa 9 GB");
      const tight = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        freeSpace: () => 8.9,
      });
      expect((await tight.createAvd("Knapp", "system-images;android-37.0;google_apis_playstore;x86_64")).ok).toBe(false);
      const createCall = calls.find((c) => c.argv[1] === "create");
      expect(createCall?.argv).toEqual([
        join(ws.sdk, "cmdline-tools", "latest", "bin", "avdmanager.bat"),
        "create",
        "avd",
        "-n",
        "Neu",
        "-k",
        "system-images;android-37.0;google_apis_playstore;x86_64",
        "-d",
        "pixel_6",
      ]);
    } finally {
      await ws.cleanup();
    }
  });

  test("creates an AVD on the selected drive and keeps it in AdbOrbit", async () => {
    const ws = await makeWorkspace();
    try {
      const driveD = join(ws.base, "driveD");
      const driveE = join(ws.base, "driveE");
      await mkdir(driveD, { recursive: true });
      await mkdir(driveE, { recursive: true });
      const pkg = "system-images;android-37.0;google_apis_playstore;x86_64";
      const { exec, calls } = makeExec(async (argv) => {
        if (argv[0].endsWith("avdmanager.bat") && argv[1] === "create") {
          const i = argv.indexOf("-p");
          const dir = i >= 0 ? argv[i + 1] : join(ws.avdHome, "AufD.avd");
          await mkdir(dir, { recursive: true });
          await writeFile(
            join(dir, "config.ini"),
            "target=android-37.0\r\nabi.type=x86_64\r\ntag.id=google_apis_playstore\r\nimage.sysdir.1=system-images\\android-37.0\\google_apis_playstore\\x86_64\\\r\n",
          );
          await writeFile(join(ws.avdHome, "AufD.ini"), `path=${dir}\r\n`);
          return ok();
        }
        return undefined;
      });
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        drives: () => [
          { root: driveD, label: "D:", freeGB: 4.2 },
          { root: driveE, label: "E:", freeGB: 120 },
        ],
        freeSpace: (dir) => (dir === driveD ? 4.2 : 120),
        devices: async () => [],
      });

      const unknown = await manager.createAvd("AufD", pkg, join(ws.base, "driveX"));
      expect(unknown.ok).toBe(false);
      expect(unknown.message).toContain("gibt es nicht");

      const noSpace = await manager.createAvd("AufD", pkg, driveD);
      expect(noSpace.ok).toBe(false);
      expect(noSpace.message).toContain("Laufwerk D:");
      expect(noSpace.message).toContain("4.2 GB");
      expect(noSpace.message).toContain("etwa 9 GB");
      expect(calls.length).toBe(0);

      const created = await manager.createAvd("AufD", pkg, driveE);
      expect(created.ok).toBe(true);
      expect(created.message).toContain("auf Laufwerk E:");
      const expectedDir = join(driveE, "Android", "avd", "AufD.avd");
      expect(created.message).toContain(expectedDir);
      const createCall = calls.find((c) => c.argv[1] === "create");
      expect(createCall?.argv).toEqual([
        join(ws.sdk, "cmdline-tools", "latest", "bin", "avdmanager.bat"),
        "create",
        "avd",
        "-n",
        "AufD",
        "-k",
        pkg,
        "-d",
        "pixel_6",
        "-p",
        expectedDir,
      ]);
      expect(await readFile(join(expectedDir, "config.ini"), "utf8")).toContain("disk.dataPartition.size=6G");

      const info = await manager.info();
      expect(info.avds.find((a) => a.name === "AufD")).toMatchObject({
        path: expectedDir,
        label: "Android 17 · Google Play · x86_64",
        running: false,
      });
      expect(info.drives.map((d) => d.label)).toEqual(["D:", "E:"]);
      expect(info.minFreeGB).toBe(9);
    } finally {
      await ws.cleanup();
    }
  });

  test("saves cores, RAM and storage for new and existing AVDs and runs a benchmark", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec } = makeExec(async (argv) => {
        if (argv[0].endsWith("avdmanager.bat") && argv[1] === "create") {
          const name = argv[argv.indexOf("-n") + 1];
          await mkdir(join(ws.avdHome, `${name}.avd`), { recursive: true });
          await writeFile(
            join(ws.avdHome, `${name}.avd`, "config.ini"),
            "abi.type=x86_64\r\nhw.cpu.ncore=2\r\nhw.ramSize=2048M\r\ndisk.dataPartition.size=6G\r\n",
          );
          await writeFile(join(ws.avdHome, `${name}.ini`), `path=${join(ws.avdHome, `${name}.avd`)}\r\n`);
          return ok();
        }
        return undefined;
      });
      const env = { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome };
      const manager = new EmulatorManager({ env, exec, devices: async () => [], freeSpace: () => 100 });
      const pkg = "system-images;android-37.0;google_apis_playstore;x86_64";
      const created = await manager.createAvd("Custom", pkg, undefined, { cores: 2, ramGB: 3, storageGB: 12 });
      expect(created.ok).toBe(true);
      expect(created.message).toContain("2 Kerne, 3 GB RAM, 12 GB Speicher");
      const cfgPath = join(ws.avdHome, "Custom.avd", "config.ini");
      let cfg = await readFile(cfgPath, "utf8");
      expect(cfg).toContain("hw.cpu.ncore=2");
      expect(cfg).toContain("hw.ramSize=3G");
      expect(cfg).toContain("disk.dataPartition.size=12G");

      // The free-space check uses the chosen storage size.
      const tight = new EmulatorManager({ env, exec, devices: async () => [], freeSpace: () => 12 });
      const noSpace = await tight.createAvd("Gros", pkg, undefined, { storageGB: 12 });
      expect(noSpace.ok).toBe(false);
      expect(noSpace.message).toContain("12 GB Datenpartition");
      expect(noSpace.message).toContain("16.2 GB");

      const updated = await manager.updateAvdSpec("Demo", { cores: 6, ramGB: 8, storageGB: 20 });
      expect(updated.ok).toBe(true);
      expect(updated.message).toContain("6 Kerne, 8 GB RAM, 20 GB Speicher");
      cfg = await readFile(join(ws.avdHome, "Demo.avd", "config.ini"), "utf8");
      expect(cfg).toContain("hw.cpu.ncore=6");
      expect(cfg).toContain("hw.ramSize=8G");
      expect(cfg).toContain("disk.dataPartition.size=20G");
      const demo = (await manager.listAvds()).find((a) => a.name === "Demo")!;
      expect(demo).toMatchObject({ cores: 6, ramGB: 8, storageGB: 20 });

      expect((await manager.updateAvdSpec("Demo", { cores: 0 })).message).toContain("zwischen 1 und 16");
      expect((await manager.updateAvdSpec("GibtEsNicht", { cores: 2 })).ok).toBe(false);
      const runningManager = new EmulatorManager({
        env,
        exec,
        devices: async () => [device("emulator-5554")],
        adbOn: async () => ({ ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" }),
      });
      const runningUpdate = await runningManager.updateAvdSpec("Demo", { cores: 2 });
      expect(runningUpdate.ok).toBe(false);
      expect(runningUpdate.message).toContain("läuft noch");

      const benchManager = new EmulatorManager({
        env,
        exec,
        devices: async () => [],
        drives: () => [
          { root: "D:\\", label: "D:", freeGB: 20 },
          { root: "E:\\", label: "E:", freeGB: 100 },
        ],
        hostResources: () => ({ cores: 16, totalRamGB: 32, freeRamGB: 20 }),
      });
      const bench = await benchManager.benchmark({ cores: 4, ramGB: 4, storageGB: 6, drive: "E:\\" });
      expect(bench.ok).toBe(true);
      if (bench.ok) {
        expect(bench.result).toMatchObject({
          drive: "E:",
          diskFreeGB: 100,
          maxEmulators: 3,
          bottleneck: "cpu",
          configured: 2,
          running: 0,
        });
      }
      expect((await benchManager.benchmark({ drive: "Z:\\" })).ok).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });

  test("deletes a stopped AVD and refuses a running one", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec, calls } = makeExec(async (argv) => {
        if (argv[1] === "delete") {
          await rm(join(ws.avdHome, "Demo.ini"), { force: true });
          return ok("AVD 'Demo' deleted.");
        }
        return undefined;
      });
      const running = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec,
        devices: async () => [device("emulator-5554")],
        adbOn: async () => ({ ok: true, stdout: "Demo\r\nOK\r\n", stderr: "" }),
      });
      const refused = await running.deleteAvd("Demo");
      expect(refused.ok).toBe(false);
      expect(refused.message).toContain("läuft noch");
      expect(calls.length).toBe(0);

      const stopped = new EmulatorManager({ env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome }, exec, devices: async () => [] });
      const deleted = await stopped.deleteAvd("Demo");
      expect(deleted.ok).toBe(true);
      expect(deleted.message).toContain("gelöscht");
      expect(calls[0].argv.slice(1)).toEqual(["delete", "avd", "-n", "Demo"]);
    } finally {
      await ws.cleanup();
    }
  });

  test("runs only one tool download when the button is clicked twice", async () => {
    const ws = await makeWorkspace();
    try {
      await rm(join(ws.sdk, "cmdline-tools"), { recursive: true, force: true });
      let fetches = 0;
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec: makeExec(() => undefined).exec,
        fetchImpl: async () => {
          fetches++;
          await new Promise((r) => setTimeout(r, 30));
          return new Response(new Uint8Array([1, 2, 3]));
        },
      });
      const [first, second] = await Promise.all([manager.installTools(), manager.installTools()]);
      expect(fetches).toBe(1);
      expect(second).toBe(first);
      expect(first.ok).toBe(false);
      expect(first.message).toContain("beschädigt");
      // After the attempt ends, a new click starts a new download.
      const third = await manager.installTools();
      expect(fetches).toBe(2);
      expect(third.message).toContain("beschädigt");
    } finally {
      await ws.cleanup();
    }
  });

  test("reports the real download progress for SDK tools", async () => {
    const ws = await makeWorkspace();
    try {
      await rm(join(ws.sdk, "cmdline-tools"), { recursive: true, force: true });
      const megabyte = new Uint8Array(1024 * 1024);
      const manager = new EmulatorManager({
        env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome },
        exec: makeExec(() => undefined).exec,
        fetchImpl: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(megabyte);
                controller.enqueue(megabyte);
                controller.enqueue(megabyte);
                controller.enqueue(megabyte);
                controller.close();
              },
            }),
            { headers: { "content-length": String(4 * 1024 * 1024) } },
          ),
      });
      const tracker = new ProgressTracker("tools-progress");
      const result = await progressStorage.run(tracker, () => manager.installTools());
      expect(result.ok).toBe(false);
      expect(result.message).toContain("beschädigt");
      const downloads = tracker
        .snapshot()
        .events.filter((e) => /Download \d+ %/.test(e.message))
        .map((e) => ({ percent: e.percent, message: e.message }));
      expect(downloads).toEqual([
        { percent: 25, message: "SDK-Werkzeuge: Download 25 % (1.0 MB von 4.0 MB)" },
        { percent: 45, message: "SDK-Werkzeuge: Download 50 % (2.0 MB von 4.0 MB)" },
        { percent: 65, message: "SDK-Werkzeuge: Download 75 % (3.0 MB von 4.0 MB)" },
        { percent: 85, message: "SDK-Werkzeuge: Download 100 % (4.0 MB von 4.0 MB)" },
      ]);
    } finally {
      await ws.cleanup();
    }
  });

  test("reports sdkmanager progress for a system image", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec } = makeExec(async (argv, opts) => {
        if (argv[0].endsWith("sdkmanager.bat") && argv.includes("system-images;android-35;google_apis;x86_64")) {
          opts?.onOutput?.("Loading package information...\r");
          opts?.onOutput?.("[===       ] 10% Fetch remote repository...   \r");
          opts?.onOutput?.("[====      ] 20% Downloading platform-35_r02.zip...\r[=====     ] 30% Downloading platform-35_r02.zip...\r[=");
          opts?.onOutput?.("=========] 50% Unzipping... android-35/a\r[=======================================] 100% Unzipping... android-35/z\r\n");
          await mkdir(join(ws.sdk, "system-images", "android-35", "google_apis", "x86_64"), { recursive: true });
          return ok("done\r\n");
        }
        return undefined;
      });
      const manager = new EmulatorManager({ env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome }, exec });
      const tracker = new ProgressTracker("image-progress");
      const result = await progressStorage.run(tracker, () => manager.installImage("system-images;android-35;google_apis;x86_64"));
      expect(result.ok).toBe(true);
      const events = tracker.snapshot().events.map((e) => ({ percent: e.percent, message: e.message }));
      expect(events).toEqual([
        { percent: 10, message: "Systemabbild: Bereite Download vor …" },
        { percent: 20, message: "Systemabbild: Lade platform-35_r02.zip …" },
        { percent: 30, message: "Systemabbild: Lade platform-35_r02.zip …" },
        { percent: 50, message: "Systemabbild: Entpacke Dateien …" },
        { percent: 100, message: "Systemabbild: Entpacke Dateien …" },
      ]);
    } finally {
      await ws.cleanup();
    }
  });

  test("downloads a missing system image with sdkmanager", async () => {
    const ws = await makeWorkspace();
    try {
      const { exec, calls } = makeExec(async (argv, opts) => {
        if (argv[0].endsWith("sdkmanager.bat") && argv.includes("system-images;android-35;google_apis;x86_64")) {
          expect(opts?.stdin).toContain("y\n");
          await mkdir(join(ws.sdk, "system-images", "android-35", "google_apis", "x86_64"), { recursive: true });
          return ok("done\r\n");
        }
        return undefined;
      });
      const manager = new EmulatorManager({ env: { ADBORBIT_SDK_ROOT: ws.sdk, ANDROID_AVD_HOME: ws.avdHome }, exec });

      const already = await manager.installImage("system-images;android-37.0;google_apis_playstore;x86_64");
      expect(already.ok).toBe(true);
      expect(already.message).toContain("schon installiert");
      expect(calls.length).toBe(0);

      expect((await manager.installImage("platforms;android-35")).ok).toBe(false);

      const loaded = await manager.installImage("system-images;android-35;google_apis;x86_64");
      expect(loaded.ok).toBe(true);
      expect(loaded.message).toContain("Systemabbild geladen");
      expect(calls[0].argv).toEqual([
        join(ws.sdk, "cmdline-tools", "latest", "bin", "sdkmanager.bat"),
        `--sdk_root=${ws.sdk}`,
        "system-images;android-35;google_apis;x86_64",
      ]);
    } finally {
      await ws.cleanup();
    }
  });
});
