import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  customPackagesFile,
  defaultPackagesFile,
  loadSamfwPackages,
  matchPackages,
  parsePackageList,
  parseSamfwPackages,
} from "../src/packages";

describe("parsePackageList", () => {
  test("reads pm list packages output and removes duplicates", () => {
    const out = "package:com.a\r\npackage:com.b\npackage:com.a\npackage:com.c\n";
    expect(parsePackageList(out)).toEqual(["com.a", "com.b", "com.c"]);
  });

  test("ignores other lines", () => {
    expect(parsePackageList("Liste:\nWarnung: etwas\n\npackage:ok.pkg\n")).toEqual(["ok.pkg"]);
  });
});

describe("parseSamfwPackages", () => {
  test("reads the SamFwTool format", () => {
    const text = "package:com.sec.android.app.applinker\npackage:com.android.keychain\n";
    expect(parseSamfwPackages(text)).toEqual(["com.sec.android.app.applinker", "com.android.keychain"]);
  });

  test("accepts plain names, comments and empty lines", () => {
    const text = "# Kommentar\n\ncom.example.eins\n  com.example.zwei  \r\npackage:com.example.eins\nungültig!\n";
    expect(parseSamfwPackages(text)).toEqual(["com.example.eins", "com.example.zwei"]);
  });
});

describe("matchPackages", () => {
  test("marks installed and disabled packages and sorts installed first", () => {
    const known = ["com.zeta", "com.alpha", "com.beta", "com.dis"];
    const result = matchPackages(known, ["com.alpha", "com.beta", "com.dis"], ["com.dis"]);
    expect(result).toEqual([
      { name: "com.alpha", installed: true, disabled: false },
      { name: "com.beta", installed: true, disabled: false },
      { name: "com.dis", installed: true, disabled: true },
      { name: "com.zeta", installed: false, disabled: false },
    ]);
  });

  test("works without a disabled list", () => {
    const result = matchPackages(["com.a"], ["com.a"]);
    expect(result).toEqual([{ name: "com.a", installed: true, disabled: false }]);
  });
});

describe("loadSamfwPackages", () => {
  test("reads a packages.txt file", async () => {
    const path = join(tmpdir(), `adborbit-packages-${randomUUID()}.txt`);
    await Bun.write(path, "package:com.eins\npackage:com.zwei\n");
    expect(await loadSamfwPackages(path)).toEqual(["com.eins", "com.zwei"]);
  });

  test("returns an empty list when the file is missing", async () => {
    expect(await loadSamfwPackages(join(tmpdir(), `fehlt-${randomUUID()}.txt`))).toEqual([]);
  });

  test("ADBORBIT_PACKAGES_FILE replaces the default path", () => {
    expect(defaultPackagesFile({ ADBORBIT_PACKAGES_FILE: "D:\\liste.txt" })).toBe("D:\\liste.txt");
    expect(defaultPackagesFile({})).toBe("C:\\SamFwTool\\packages.txt");
  });

  test("customPackagesFile uses the env path or a file in the project folder", () => {
    expect(customPackagesFile({ ADBORBIT_CUSTOM_PACKAGES_FILE: "D:\\eigene.txt" })).toBe("D:\\eigene.txt");
    expect(customPackagesFile({})).toContain("custom-packages.txt");
  });

  test("reads the real SamFwTool list when it exists on this machine", async () => {
    const packages = await loadSamfwPackages();
    if (packages.length === 0) return; // File not on this machine.
    expect(packages.length).toBeGreaterThan(100);
    expect(packages).toContain("com.android.keychain");
  });
});
