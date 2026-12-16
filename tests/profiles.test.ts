import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  defaultProfilesFile,
  loadProfiles,
  normalizePackages,
  parseProfiles,
  removeProfile,
  saveProfiles,
  upsertProfile,
  type PackageProfile,
} from "../src/profiles";

describe("normalizePackages", () => {
  test("keeps valid names, removes duplicates and sorts", () => {
    expect(normalizePackages(["com.b", " com.a ", "com.b", "ungültig!", "", 42])).toEqual(["42", "com.a", "com.b"]);
  });
});

describe("parseProfiles", () => {
  test("reads profiles and repairs the package list", () => {
    const text = JSON.stringify({
      profiles: [
        { id: "1", name: "Samsung", packages: ["com.z", "com.a", "com.a", "bad name"] },
        { id: "2", name: "Nur Name" },
      ],
    });
    expect(parseProfiles(text)).toEqual([
      { id: "1", name: "Samsung", packages: ["com.a", "com.z"] },
      { id: "2", name: "Nur Name", packages: [] },
    ]);
  });

  test("skips entries without id or name and duplicates", () => {
    const text = JSON.stringify({
      profiles: [
        { id: "1", name: "Eins", packages: ["com.a"] },
        { id: "1", name: "Doppelte Id", packages: ["com.b"] },
        { id: "2", name: "eins", packages: ["com.c"] },
        { id: "", name: "Ohne Id", packages: [] },
        { id: "3", name: "", packages: [] },
        "quatsch",
        null,
      ],
    });
    expect(parseProfiles(text)).toEqual([{ id: "1", name: "Eins", packages: ["com.a"] }]);
  });

  test("broken or foreign JSON gives an empty list", () => {
    expect(parseProfiles("kein json")).toEqual([]);
    expect(parseProfiles("{}")).toEqual([]);
    expect(parseProfiles('{"profiles": 5}')).toEqual([]);
    expect(parseProfiles("[]")).toEqual([]);
  });
});

describe("upsertProfile", () => {
  const base: PackageProfile[] = [{ id: "alt", name: "Samsung", packages: ["com.a"] }];

  test("adds a new profile with an id", () => {
    const { profiles, profile, replaced } = upsertProfile(base, "  Xiaomi  ", ["com.x", "com.y", "com.x"]);
    expect(replaced).toBe(false);
    expect(profile.name).toBe("Xiaomi");
    expect(profile.packages).toEqual(["com.x", "com.y"]);
    expect(profile.id.length).toBeGreaterThan(0);
    expect(profiles.length).toBe(2);
    expect(profiles[1]).toEqual(profile);
    expect(base.length).toBe(1); // The input list is not changed.
  });

  test("updates a profile with the same name, ignoring case", () => {
    const { profiles, profile, replaced } = upsertProfile(base, "samsung", ["com.z", "com.b"]);
    expect(replaced).toBe(true);
    expect(profile.id).toBe("alt");
    expect(profile.name).toBe("samsung");
    expect(profile.packages).toEqual(["com.b", "com.z"]);
    expect(profiles).toEqual([profile]);
  });
});

describe("removeProfile", () => {
  test("removes only the given profile", () => {
    const profiles: PackageProfile[] = [
      { id: "1", name: "A", packages: [] },
      { id: "2", name: "B", packages: [] },
    ];
    expect(removeProfile(profiles, "1")).toEqual([{ id: "2", name: "B", packages: [] }]);
    expect(removeProfile(profiles, "fehlt")).toEqual(profiles);
  });
});

describe("saveProfiles and loadProfiles", () => {
  test("writes and reads a profile file", async () => {
    const path = join(tmpdir(), `adborbit-profiles-${randomUUID()}.json`);
    const profiles: PackageProfile[] = [{ id: "1", name: "Test", packages: ["com.a", "com.b"] }];
    await saveProfiles(profiles, path);
    expect(await loadProfiles(path)).toEqual(profiles);
    const text = await Bun.file(path).text();
    expect(JSON.parse(text)).toEqual({ profiles });
  });

  test("returns an empty list when the file is missing", async () => {
    expect(await loadProfiles(join(tmpdir(), `fehlt-${randomUUID()}.json`))).toEqual([]);
  });

  test("ADBORBIT_PROFILES_FILE replaces the default path", () => {
    expect(defaultProfilesFile({ ADBORBIT_PROFILES_FILE: "D:\\profile.json" })).toBe("D:\\profile.json");
    expect(defaultProfilesFile({})).toContain("profiles.json");
  });
});
