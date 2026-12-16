import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_SAVED_LOAD_TESTS,
  addLoadTest,
  defaultLoadTestsFile,
  loadLoadTests,
  parseLoadTests,
  saveLoadTests,
  type SavedLoadTest,
} from "../src/loadtests";

const baseEntry = {
  name: "Demo",
  serial: "emulator-5554",
  bootMs: 36000,
  measureMs: 6000,
  baselineCpuPercent: 11.4,
  loadCpuPercent: 19.1,
  cpuImpactPercent: 7.7,
  baselineFreeRamGB: 15.14,
  loadFreeRamGB: 11.66,
  ramUsedGB: 3.48,
  spec: { cores: 4, ramGB: 2, storageGB: 6 },
};

describe("load test storage", () => {
  test("uses loadtests.json in the working folder or ADBORBIT_LOADTESTS_FILE", () => {
    expect(defaultLoadTestsFile({})).toBe(join(process.cwd(), "loadtests.json"));
    expect(defaultLoadTestsFile({ ADBORBIT_LOADTESTS_FILE: "C:\\temp\\mine.json" })).toBe("C:\\temp\\mine.json");
  });

  test("parses valid saved results and ignores broken entries", () => {
    const text = JSON.stringify({
      loadTests: [
        { ...baseEntry, id: "alt", finishedAt: "2026-12-16T13:00:00.000Z", name: "Alt" },
        { ...baseEntry, id: "neu", finishedAt: "2026-12-16T14:00:00.000Z", name: "Neu" },
        { ...baseEntry, id: "kaputt", finishedAt: "kein datum", name: "Kaputt" },
        { ...baseEntry, id: "zahlen", finishedAt: "2026-12-16T15:00:00.000Z", name: "Zahlen", cpuImpactPercent: "viel" },
        "quatsch",
        null,
      ],
    });
    const parsed = parseLoadTests(text);
    expect(parsed.map((entry) => entry.name)).toEqual(["Neu", "Alt"]);
    expect(parsed[0]).toMatchObject({ id: "neu", bootMs: 36000, cpuImpactPercent: 7.7, ramUsedGB: 3.48 });
  });

  test("broken or foreign JSON gives an empty list", () => {
    expect(parseLoadTests("kein json")).toEqual([]);
    expect(parseLoadTests("{}")).toEqual([]);
    expect(parseLoadTests('{"loadTests": 5}')).toEqual([]);
    expect(parseLoadTests("[]")).toEqual([]);
  });

  test("loadLoadTests gives an empty list for a missing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adborbit-loadtests-test-"));
    try {
      expect(await loadLoadTests(join(dir, "fehlt.json"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("adds results, keeps the newest first and limits the file size", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adborbit-loadtests-test-"));
    const path = join(dir, "loadtests.json");
    try {
      const first = await addLoadTest(path, { ...baseEntry, finishedAt: "2026-12-16T13:00:00.000Z", name: "Erster" });
      expect(first.id.length).toBeGreaterThan(0);
      expect(first.finishedAt).toBe("2026-12-16T13:00:00.000Z");

      const second = await addLoadTest(path, { ...baseEntry, finishedAt: "2026-12-16T14:00:00.000Z", name: "Zweiter" });
      const loaded = await loadLoadTests(path);
      expect(loaded.map((entry) => entry.name)).toEqual(["Zweiter", "Erster"]);
      expect(loaded[1].id).toBe(first.id);
      expect(second.name).toBe("Zweiter");

      const many: SavedLoadTest[] = Array.from({ length: MAX_SAVED_LOAD_TESTS + 5 }, (_, i) => ({
        id: `id-${i}`,
        finishedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
        ...baseEntry,
        name: `Test ${i}`,
      }));
      await saveLoadTests(many, path);
      const capped = await addLoadTest(path, { ...baseEntry, finishedAt: "2026-12-17T00:00:00.000Z", name: "Neuster" });
      const afterCap = await loadLoadTests(path);
      expect(afterCap).toHaveLength(MAX_SAVED_LOAD_TESTS);
      expect(afterCap[0].id).toBe(capped.id);
      expect(afterCap[0].name).toBe("Neuster");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
