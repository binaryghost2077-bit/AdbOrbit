export interface ExportResult {
  serial: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

export interface ExportEntry {
  action: string;
  at: string;
  results: ExportResult[];
}

export type ExportFormat = "text" | "json" | "csv";

export const EXPORT_TYPES: Record<ExportFormat, string> = {
  text: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

/** Read the entries sent by the browser and keep only valid fields. */
export function normalizeEntries(raw: unknown): ExportEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: ExportEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const action = typeof e.action === "string" ? e.action.trim() : "";
    if (!action) continue;
    const at = typeof e.at === "string" ? e.at : "";
    const rawResults = Array.isArray(e.results) ? e.results : [];
    const results: ExportResult[] = [];
    for (const item2 of rawResults) {
      if (!item2 || typeof item2 !== "object") continue;
      const r = item2 as Record<string, unknown>;
      results.push({
        serial: String(r.serial ?? ""),
        ok: r.ok === true,
        exitCode: typeof r.exitCode === "number" ? r.exitCode : null,
        durationMs: typeof r.durationMs === "number" ? r.durationMs : 0,
        timedOut: r.timedOut === true,
        stdout: typeof r.stdout === "string" ? r.stdout : "",
        stderr: typeof r.stderr === "string" ? r.stderr : "",
      });
    }
    if (results.length === 0) continue;
    entries.push({ action, at, results });
  }
  return entries;
}

export function statusLabel(result: ExportResult): string {
  if (result.ok) return "OK";
  return result.timedOut ? "Zeitüberschreitung" : "Fehler";
}

export function formatText(entries: ExportEntry[], exportedAt?: string): string {
  const lines: string[] = ["AdbOrbit – Ergebnisse"];
  if (exportedAt) lines.push(`Exportiert: ${exportedAt}`);
  for (const entry of entries) {
    lines.push("", `=== ${entry.action} ===`);
    if (entry.at) lines.push(`Zeitpunkt: ${entry.at}`);
    for (const r of entry.results) {
      lines.push("", `Gerät: ${r.serial}`, `Status: ${statusLabel(r)}`, `Dauer: ${r.durationMs} ms`);
      const out = r.stdout.trimEnd();
      const err = r.stderr.trimEnd();
      if (out) lines.push("Ausgabe:", out);
      if (err) lines.push("Fehler:", err);
    }
  }
  return lines.join("\n") + "\n";
}

export function formatJson(entries: ExportEntry[], exportedAt?: string): string {
  const data = {
    tool: "adborbit",
    ...(exportedAt ? { exportedAt } : {}),
    entries: entries.map((entry) => ({
      action: entry.action,
      at: entry.at,
      results: entry.results.map((r) => ({
        serial: r.serial,
        status: statusLabel(r),
        ok: r.ok,
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        timedOut: r.timedOut,
        stdout: r.stdout,
        stderr: r.stderr,
      })),
    })),
  };
  return JSON.stringify(data, null, 2) + "\n";
}

function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export const CSV_HEADER = ["Aktion", "Zeitpunkt", "Gerät", "Status", "Exit-Code", "Dauer (ms)", "Ausgabe", "Fehler"];

export function formatCsv(entries: ExportEntry[]): string {
  const rows: string[] = [CSV_HEADER.map(csvField).join(",")];
  for (const entry of entries) {
    for (const r of entry.results) {
      rows.push(
        [
          csvField(entry.action),
          csvField(entry.at),
          csvField(r.serial),
          csvField(statusLabel(r)),
          r.exitCode === null ? "" : String(r.exitCode),
          String(r.durationMs),
          csvField(r.stdout),
          csvField(r.stderr),
        ].join(","),
      );
    }
  }
  return rows.join("\r\n") + "\r\n";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** File name with local date and time, e.g. adborbit-ergebnisse-20261216-072000.csv. */
export function exportFilename(format: ExportFormat, date: Date = new Date()): string {
  const stamp =
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  const ext = format === "text" ? "txt" : format;
  return `adborbit-ergebnisse-${stamp}.${ext}`;
}
