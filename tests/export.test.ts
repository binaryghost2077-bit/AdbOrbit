import { describe, expect, test } from "bun:test";
import {
  CSV_HEADER,
  exportFilename,
  formatCsv,
  formatJson,
  formatText,
  normalizeEntries,
  statusLabel,
  type ExportEntry,
} from "../src/export";

const ENTRIES: ExportEntry[] = [
  {
    action: "Shell: getprop ro.product.model",
    at: "2026-12-16T06:20:00.000Z",
    results: [
      { serial: "emulator-5554", ok: true, exitCode: 0, durationMs: 78, timedOut: false, stdout: "sdk_gphone", stderr: "" },
      { serial: "phone-2", ok: false, exitCode: 1, durationMs: 1200, timedOut: false, stdout: "", stderr: "device offline" },
    ],
  },
  {
    action: "Profil „Standard“: Deaktivieren",
    at: "2026-12-16T06:21:00.000Z",
    results: [
      {
        serial: "emulator-5554",
        ok: true,
        exitCode: 0,
        durationMs: 293,
        timedOut: false,
        stdout: 'com.a: Package com.a new state: disabled-user\nFertig: 1 geändert, "0" Fehler',
        stderr: "",
      },
    ],
  },
];

describe("normalizeEntries", () => {
  test("keeps valid entries and fills missing fields", () => {
    const entries = normalizeEntries([
      { action: " Info lesen ", at: "2026-01-01T00:00:00Z", results: [{ serial: "a", ok: true, stdout: "x" }] },
      { action: "", results: [{ serial: "a", ok: true }] },
      { action: "Ohne Ergebnisse", results: [] },
      { action: "Mit Schrott", results: [null, "x", { serial: 5, ok: "ja", exitCode: "1", durationMs: "9" }] },
      null,
      "quatsch",
    ]);
    expect(entries.length).toBe(2);
    expect(entries[0]).toEqual({
      action: "Info lesen",
      at: "2026-01-01T00:00:00Z",
      results: [{ serial: "a", ok: true, exitCode: null, durationMs: 0, timedOut: false, stdout: "x", stderr: "" }],
    });
    expect(entries[1].results).toEqual([
      { serial: "5", ok: false, exitCode: null, durationMs: 0, timedOut: false, stdout: "", stderr: "" },
    ]);
  });

  test("non-array input gives an empty list", () => {
    expect(normalizeEntries(null)).toEqual([]);
    expect(normalizeEntries("x")).toEqual([]);
  });
});

describe("statusLabel", () => {
  test("names OK, timeout and error", () => {
    const base = { serial: "a", exitCode: 0, durationMs: 1, stdout: "", stderr: "" };
    expect(statusLabel({ ...base, ok: true, timedOut: false })).toBe("OK");
    expect(statusLabel({ ...base, ok: false, timedOut: true })).toBe("Zeitüberschreitung");
    expect(statusLabel({ ...base, ok: false, timedOut: false })).toBe("Fehler");
  });
});

describe("formatText", () => {
  test("lists action, device, status, duration and output", () => {
    const text = formatText(ENTRIES, "2026-12-16T06:22:00.000Z");
    expect(text.startsWith("AdbOrbit – Ergebnisse\nExportiert: 2026-12-16T06:22:00.000Z\n")).toBe(true);
    expect(text).toContain("=== Shell: getprop ro.product.model ===");
    expect(text).toContain("Gerät: emulator-5554\nStatus: OK\nDauer: 78 ms\nAusgabe:\nsdk_gphone\n");
    expect(text).toContain("Gerät: phone-2\nStatus: Fehler\nDauer: 1200 ms\nFehler:\ndevice offline");
    expect(text).toContain("=== Profil „Standard“: Deaktivieren ===");
    expect(text).toContain("Dauer: 293 ms");
    expect(text.endsWith("\n")).toBe(true);
  });
});

describe("formatJson", () => {
  test("writes valid JSON with status per result", () => {
    const data = JSON.parse(formatJson(ENTRIES, "2026-12-16T06:22:00.000Z"));
    expect(data.tool).toBe("adborbit");
    expect(data.exportedAt).toBe("2026-12-16T06:22:00.000Z");
    expect(data.entries.length).toBe(2);
    expect(data.entries[0].action).toBe("Shell: getprop ro.product.model");
    expect(data.entries[0].results[0]).toEqual({
      serial: "emulator-5554",
      status: "OK",
      ok: true,
      exitCode: 0,
      durationMs: 78,
      timedOut: false,
      stdout: "sdk_gphone",
      stderr: "",
    });
    expect(data.entries[0].results[1].status).toBe("Fehler");
    expect(data.entries[1].results[0].durationMs).toBe(293);
  });
});

describe("formatCsv", () => {
  test("has a header and one row per device result", () => {
    const csv = formatCsv(ENTRIES);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe(CSV_HEADER.join(","));
    expect(lines.length).toBe(4);
    expect(lines[1]).toBe("Shell: getprop ro.product.model,2026-12-16T06:20:00.000Z,emulator-5554,OK,0,78,sdk_gphone,");
    expect(lines[2]).toBe("Shell: getprop ro.product.model,2026-12-16T06:20:00.000Z,phone-2,Fehler,1,1200,,device offline");
  });

  test("quotes fields with comma, quote and line break", () => {
    const csv = formatCsv([ENTRIES[1]]);
    const line = csv.trimEnd().split("\r\n")[1];
    expect(line).toBe(
      'Profil „Standard“: Deaktivieren,2026-12-16T06:21:00.000Z,emulator-5554,OK,0,293,"com.a: Package com.a new state: disabled-user\nFertig: 1 geändert, ""0"" Fehler",',
    );
  });

  test("empty exit code stays empty", () => {
    const entry: ExportEntry = {
      action: "Test",
      at: "",
      results: [{ serial: "x", ok: false, exitCode: null, durationMs: 5, timedOut: true, stdout: "", stderr: "Zeitüberschreitung" }],
    };
    expect(formatCsv([entry]).trimEnd().split("\r\n")[1]).toBe("Test,,x,Zeitüberschreitung,,5,,Zeitüberschreitung");
  });
});

describe("exportFilename", () => {
  test("uses local date, time and the right ending", () => {
    const date = new Date(2026, 11, 16, 7, 5, 9);
    expect(exportFilename("text", date)).toBe("adborbit-ergebnisse-20261216-070509.txt");
    expect(exportFilename("json", date)).toBe("adborbit-ergebnisse-20261216-070509.json");
    expect(exportFilename("csv", date)).toBe("adborbit-ergebnisse-20261216-070509.csv");
  });
});
