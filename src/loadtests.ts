import { randomUUID } from "node:crypto";
import { join } from "node:path";

export interface SavedLoadTest {
  id: string;
  /** ISO time when the load test finished. */
  finishedAt: string;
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
  spec: {
    cores: number;
    ramGB: number;
    storageGB: number;
  };
}

export const MAX_SAVED_LOAD_TESTS = 50;

/** Path of the saved load tests. ADBORBIT_LOADTESTS_FILE replaces it. */
export function defaultLoadTestsFile(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ADBORBIT_LOADTESTS_FILE?.trim();
  return custom ? custom : join(process.cwd(), "loadtests.json");
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Read saved load tests from JSON text. Broken data gives an empty list. */
export function parseLoadTests(text: string): SavedLoadTest[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const raw = (data as { loadTests?: unknown } | null)?.loadTests;
  if (!Array.isArray(raw)) return [];
  const out: SavedLoadTest[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const finishedAt = typeof entry.finishedAt === "string" ? entry.finishedAt.trim() : "";
    if (!name || !finishedAt || Number.isNaN(Date.parse(finishedAt))) continue;
    const id = typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : randomUUID();
    if (ids.has(id)) continue;
    const measureMs = finiteNumber(entry.measureMs);
    const baselineCpuPercent = finiteNumber(entry.baselineCpuPercent);
    const loadCpuPercent = finiteNumber(entry.loadCpuPercent);
    const cpuImpactPercent = finiteNumber(entry.cpuImpactPercent);
    const baselineFreeRamGB = finiteNumber(entry.baselineFreeRamGB);
    const loadFreeRamGB = finiteNumber(entry.loadFreeRamGB);
    const ramUsedGB = finiteNumber(entry.ramUsedGB);
    const bootMs = entry.bootMs === null || entry.bootMs === undefined ? null : finiteNumber(entry.bootMs);
    const specRaw = entry.spec && typeof entry.spec === "object" ? (entry.spec as Record<string, unknown>) : {};
    const cores = finiteNumber(specRaw.cores);
    const ramGB = finiteNumber(specRaw.ramGB);
    const storageGB = finiteNumber(specRaw.storageGB);
    if (
      measureMs === null ||
      baselineCpuPercent === null ||
      loadCpuPercent === null ||
      cpuImpactPercent === null ||
      baselineFreeRamGB === null ||
      loadFreeRamGB === null ||
      ramUsedGB === null ||
      cores === null ||
      ramGB === null ||
      storageGB === null
    ) {
      continue;
    }
    ids.add(id);
    out.push({
      id,
      finishedAt,
      name,
      serial: typeof entry.serial === "string" && entry.serial.trim() ? entry.serial.trim() : null,
      bootMs,
      measureMs,
      baselineCpuPercent,
      loadCpuPercent,
      cpuImpactPercent,
      baselineFreeRamGB,
      loadFreeRamGB,
      ramUsedGB,
      spec: { cores, ramGB, storageGB },
    });
  }
  return out.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt)).slice(0, MAX_SAVED_LOAD_TESTS);
}

/** Load saved load tests from disk. A missing file gives an empty list. Newest first. */
export async function loadLoadTests(path: string = defaultLoadTestsFile()): Promise<SavedLoadTest[]> {
  try {
    return parseLoadTests(await Bun.file(path).text());
  } catch {
    return [];
  }
}

export async function saveLoadTests(loadTests: SavedLoadTest[], path: string = defaultLoadTestsFile()): Promise<void> {
  await Bun.write(path, JSON.stringify({ loadTests }, null, 2) + "\n");
}

/** Add one finished load test. Keeps the newest MAX_SAVED_LOAD_TESTS entries. */
export async function addLoadTest(
  path: string,
  input: Omit<SavedLoadTest, "id" | "finishedAt"> & { id?: string; finishedAt?: string },
): Promise<SavedLoadTest> {
  const record: SavedLoadTest = {
    id: input.id?.trim() || randomUUID(),
    finishedAt: input.finishedAt || new Date().toISOString(),
    name: input.name,
    serial: input.serial,
    bootMs: input.bootMs,
    measureMs: input.measureMs,
    baselineCpuPercent: input.baselineCpuPercent,
    loadCpuPercent: input.loadCpuPercent,
    cpuImpactPercent: input.cpuImpactPercent,
    baselineFreeRamGB: input.baselineFreeRamGB,
    loadFreeRamGB: input.loadFreeRamGB,
    ramUsedGB: input.ramUsedGB,
    spec: { ...input.spec },
  };
  const existing = await loadLoadTests(path);
  const next = [record, ...existing.filter((item) => item.id !== record.id)]
    .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
    .slice(0, MAX_SAVED_LOAD_TESTS);
  await saveLoadTests(next, path);
  return record;
}
