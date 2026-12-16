import { join } from "node:path";

export interface KnownPackage {
  name: string;
  installed: boolean;
  disabled: boolean;
}

/** Read package names from `pm list packages` output. */
export function parsePackageList(output: string): string[] {
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const m = line.trim().match(/^package:(\S+)$/);
    if (m) seen.add(m[1]);
  }
  return [...seen];
}

/** Read package names from a SamFwTool packages.txt file. */
export function parseSamfwPackages(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const name = t.startsWith("package:") ? t.slice("package:".length).trim() : t;
    if (/^[A-Za-z0-9_.]+$/.test(name)) seen.add(name);
  }
  return [...seen];
}

/** Path of the SamFwTool package list. ADBORBIT_PACKAGES_FILE replaces it. */
export function defaultPackagesFile(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ADBORBIT_PACKAGES_FILE?.trim();
  return custom ? custom : "C:\\SamFwTool\\packages.txt";
}

/** Path of the package list uploaded in the browser. ADBORBIT_CUSTOM_PACKAGES_FILE replaces it. */
export function customPackagesFile(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ADBORBIT_CUSTOM_PACKAGES_FILE?.trim();
  return custom ? custom : join(process.cwd(), "custom-packages.txt");
}

/** Load the package list. A missing file gives an empty list. */
export async function loadSamfwPackages(path: string = defaultPackagesFile()): Promise<string[]> {
  try {
    const text = await Bun.file(path).text();
    return parseSamfwPackages(text);
  } catch {
    return [];
  }
}

/** Compare the SamFwTool list with the packages on the device. */
export function matchPackages(known: string[], installed: string[], disabled: string[] = []): KnownPackage[] {
  const installedSet = new Set(installed);
  const disabledSet = new Set(disabled);
  return known
    .map((name) => ({ name, installed: installedSet.has(name), disabled: disabledSet.has(name) }))
    .sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
}
