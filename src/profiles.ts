import { randomUUID } from "node:crypto";
import { join } from "node:path";

export interface PackageProfile {
  id: string;
  name: string;
  packages: string[];
}

/** Path of the profile file. ADBORBIT_PROFILES_FILE replaces it. */
export function defaultProfilesFile(env: Record<string, string | undefined> = process.env): string {
  const custom = env.ADBORBIT_PROFILES_FILE?.trim();
  return custom ? custom : join(process.cwd(), "profiles.json");
}

/** Keep valid package names only, remove duplicates, sort them. */
export function normalizePackages(list: unknown[]): string[] {
  const seen = new Set<string>();
  for (const value of list) {
    const name = String(value).trim();
    if (/^[A-Za-z0-9_.]+$/.test(name)) seen.add(name);
  }
  return [...seen].sort();
}

/** Read profiles from the JSON text. Broken data gives an empty list. */
export function parseProfiles(text: string): PackageProfile[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const raw = (data as { profiles?: unknown } | null)?.profiles;
  if (!Array.isArray(raw)) return [];

  const profiles: PackageProfile[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as { id?: unknown; name?: unknown; packages?: unknown };
    const id = typeof p.id === "string" ? p.id.trim() : "";
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (!id || !name) continue;
    if (ids.has(id) || names.has(name.toLowerCase())) continue;
    ids.add(id);
    names.add(name.toLowerCase());
    profiles.push({ id, name, packages: normalizePackages(Array.isArray(p.packages) ? p.packages : []) });
  }
  return profiles;
}

/** Load profiles from disk. A missing file gives an empty list. */
export async function loadProfiles(path: string = defaultProfilesFile()): Promise<PackageProfile[]> {
  try {
    return parseProfiles(await Bun.file(path).text());
  } catch {
    return [];
  }
}

export async function saveProfiles(profiles: PackageProfile[], path: string = defaultProfilesFile()): Promise<void> {
  await Bun.write(path, JSON.stringify({ profiles }, null, 2) + "\n");
}

/**
 * Add a profile, or update the packages when a profile with the same name exists.
 * The name comparison ignores upper and lower case.
 */
export function upsertProfile(
  profiles: PackageProfile[],
  name: string,
  packages: unknown[],
): { profiles: PackageProfile[]; profile: PackageProfile; replaced: boolean } {
  const cleanName = name.trim();
  const cleanPackages = normalizePackages(packages);
  const existing = profiles.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
  const profile: PackageProfile = existing
    ? { ...existing, name: cleanName, packages: cleanPackages }
    : { id: randomUUID(), name: cleanName, packages: cleanPackages };
  const next = existing ? profiles.map((p) => (p.id === profile.id ? profile : p)) : [...profiles, profile];
  return { profiles: next, profile, replaced: Boolean(existing) };
}

export function removeProfile(profiles: PackageProfile[], id: string): PackageProfile[] {
  return profiles.filter((p) => p.id !== id);
}
