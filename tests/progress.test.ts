import { describe, expect, test } from "bun:test";
import { ProgressHub, ProgressTracker, progressStorage, report } from "../src/progress";

describe("progress tracker", () => {
  test("keeps events in order, clamps percent and filters by seq", () => {
    let now = 1000;
    const tracker = new ProgressTracker("op-1", () => now);
    tracker.push(10, "Start");
    now += 50;
    const second = tracker.push(150, "Fast fertig", "ok", "3 Geräte");
    now += 50;
    tracker.push(-5, "Zurück");

    expect(second).toEqual({ seq: 2, time: 1050, percent: 100, message: "Fast fertig", level: "ok", detail: "3 Geräte" });
    expect(tracker.snapshot().events.map((e) => [e.seq, e.percent, e.message])).toEqual([
      [1, 10, "Start"],
      [2, 100, "Fast fertig"],
      [3, 0, "Zurück"],
    ]);
    expect(tracker.snapshot(1).events.map((e) => e.seq)).toEqual([2, 3]);
    expect(tracker.snapshot().percent).toBe(0);
    expect(tracker.snapshot().message).toBe("Zurück");
  });

  test("finish sets done, ok and 100 percent", () => {
    const tracker = new ProgressTracker("op-2", () => 500);
    tracker.push(40, "Läuft");
    const done = tracker.finish(false, "Fehlgeschlagen");
    expect(done.percent).toBe(100);
    expect(done.level).toBe("error");
    expect(tracker.isDone).toBe(true);
    expect(tracker.snapshot()).toMatchObject({ done: true, ok: false, percent: 100, message: "Fehlgeschlagen" });
  });

  test("complete marks the action as done without adding an event", () => {
    const tracker = new ProgressTracker("op-3", () => 500);
    tracker.push(95, "Fertig");
    tracker.complete(true);
    expect(tracker.isDone).toBe(true);
    expect(tracker.snapshot()).toMatchObject({ done: true, ok: true, percent: 100, message: "Fertig" });
    expect(tracker.snapshot().events).toHaveLength(1);
  });
});

describe("progress hub", () => {
  test("stores snapshots per action and reports unknown actions as done", () => {
    let now = 10_000;
    const hub = new ProgressHub(() => now);
    const tracker = hub.start("abc");
    tracker.push(25, "Gerät 1 fertig");
    now += 1000;
    tracker.finish(true, "Fertig");

    expect(hub.snapshot("abc")).toMatchObject({ op: "abc", done: true, ok: true, percent: 100, message: "Fertig" });
    expect(hub.snapshot("abc", 1).events.map((e) => e.message)).toEqual(["Fertig"]);
    expect(hub.snapshot("unbekannt")).toMatchObject({ events: [], done: true, ok: false });
  });

  test("removes old trackers and keeps the newest ones", () => {
    let now = 0;
    const hub = new ProgressHub(() => now, 1000, 2);
    hub.start("alt");
    now = 10;
    hub.start("a");
    now = 20;
    hub.start("b");
    // Over the limit: the oldest tracker goes away.
    expect(hub.get("alt")).toBeUndefined();
    expect(hub.get("a")).toBeDefined();
    now = 500;
    hub.start("c");
    expect(hub.get("a")).toBeUndefined();
    expect(hub.get("b")).toBeDefined();
    expect(hub.get("c")).toBeDefined();

    // Updates keep a tracker fresh; an inactive tracker is removed after the max age.
    now = 700;
    hub.get("b")?.push(50, "noch aktiv");
    now = 1600;
    expect(hub.get("c")).toBeUndefined();
    expect(hub.get("b")).toBeDefined();
    now = 1800;
    expect(hub.get("b")).toBeUndefined();
  });

  test("stores title and origin and lists trackers by origin", () => {
    let now = 1000;
    const hub = new ProgressHub(() => now);
    const mcp = hub.start("mcp-1", { title: "MCP: Shell: id", origin: "mcp" });
    mcp.push(10, "Start");
    now = 1500;
    hub.start("browser-1");
    now = 2000;
    const mcp2 = hub.start("mcp-2", { title: "MCP: Screenshot", origin: "mcp" });
    mcp2.push(50, "Läuft");
    now = 2500;
    mcp2.markDone(true, "Screenshot: 1/1 OK");

    const list = hub.list("mcp");
    expect(list.map((s) => s.op)).toEqual(["mcp-1", "mcp-2"]);
    expect(list[0]).toMatchObject({ title: "MCP: Shell: id", origin: "mcp", startedAt: 1000, done: false });
    expect(list[1]).toMatchObject({ title: "MCP: Screenshot", percent: 100, done: true, ok: true, message: "Screenshot: 1/1 OK" });
    expect(list[1].events.map((e) => e.message)).toEqual(["Läuft"]);
    expect(hub.list().map((s) => s.op)).toEqual(["mcp-1", "browser-1", "mcp-2"]);
    expect(hub.list("mcp")[0]).toMatchObject({ updatedAt: 1000 });
  });

  test("markDone keeps the message when none is given and marks errors", () => {
    const tracker = new ProgressTracker("op-4", () => 500, { title: "MCP: Test", origin: "mcp" });
    tracker.push(40, "Läuft");
    tracker.markDone(false);
    expect(tracker.snapshot()).toMatchObject({ done: true, ok: false, percent: 100, message: "Läuft", title: "MCP: Test", origin: "mcp" });
    tracker.markDone(true, "Fertig.");
    expect(tracker.snapshot()).toMatchObject({ done: true, ok: true, message: "Fertig." });
    expect(tracker.snapshot().events).toHaveLength(1);
  });

  test("report writes to the tracker of the current request", async () => {
    const tracker = new ProgressTracker("req-1");
    await progressStorage.run(tracker, async () => {
      report(10, "Prüfe Auswahl");
      await Bun.sleep(1);
      report(60, "Lese Info", "info");
    });
    expect(tracker.snapshot().events.map((e) => [e.percent, e.message, e.level])).toEqual([
      [10, "Prüfe Auswahl", "step"],
      [60, "Lese Info", "info"],
    ]);
    // Outside a request, report does nothing.
    expect(() => report(50, "Ohne Auftrag")).not.toThrow();
  });
});
