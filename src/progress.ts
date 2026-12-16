import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Live progress for one running action.
 * The browser polls /api/progress?op=<id>&since=<seq> while its request is running
 * and shows the events in the console at the bottom of every page.
 */

export type ProgressLevel = "start" | "info" | "step" | "ok" | "error";

export interface ProgressEvent {
  seq: number;
  time: number;
  percent: number;
  message: string;
  level: ProgressLevel;
  detail?: string;
}

export interface ProgressSnapshot {
  op: string;
  events: ProgressEvent[];
  percent: number;
  message: string;
  level: ProgressLevel;
  done: boolean;
  ok: boolean;
  /** Console title, e.g. for actions started by MCP. */
  title: string;
  /** Who started the action, e.g. "mcp". Empty for browser actions. */
  origin: string;
  startedAt: number;
  updatedAt: number;
}

export interface ProgressMeta {
  title?: string;
  origin?: string;
}

export class ProgressTracker {
  readonly id: string;
  readonly title: string;
  readonly origin: string;
  readonly startedAt: number;
  /** Last update time (ms since 1970), used to remove old trackers. */
  updatedAt: number;
  private events: ProgressEvent[] = [];
  private seq = 0;
  private percentValue = 0;
  private messageValue = "";
  private levelValue: ProgressLevel = "info";
  private doneValue = false;
  private okValue = false;
  private readonly now: () => number;

  constructor(id: string, now: () => number = () => Date.now(), meta: ProgressMeta = {}) {
    this.id = id;
    this.now = now;
    this.title = meta.title ?? "";
    this.origin = meta.origin ?? "";
    this.startedAt = this.now();
    this.updatedAt = this.startedAt;
  }

  get isDone(): boolean {
    return this.doneValue;
  }

  push(percent: number, message: string, level: ProgressLevel = "step", detail?: string): ProgressEvent {
    const value = Number.isFinite(percent) ? Math.round(percent) : 0;
    const clamped = Math.max(0, Math.min(100, value));
    const event: ProgressEvent = { seq: ++this.seq, time: this.now(), percent: clamped, message, level };
    if (detail) event.detail = detail;
    this.events.push(event);
    if (this.events.length > 250) this.events.splice(0, this.events.length - 250);
    this.percentValue = clamped;
    this.messageValue = message;
    this.levelValue = level;
    this.updatedAt = event.time;
    return event;
  }

  /** Mark the action as finished without adding another log line. */
  complete(ok: boolean): void {
    this.doneValue = true;
    this.okValue = ok;
    this.percentValue = 100;
  }

  /** Mark the action as finished: 100 % and OK or error. */
  finish(ok: boolean, message: string, percent = 100): ProgressEvent {
    this.complete(ok);
    return this.push(percent, message, ok ? "ok" : "error");
  }

  /**
   * Set the final state without another event. Used when the caller knows the
   * result only after the HTTP request (e.g. MCP actions).
   */
  markDone(ok: boolean, message?: string): void {
    this.complete(ok);
    if (message) this.messageValue = message;
    this.updatedAt = this.now();
  }

  /** Events newer than `since` plus the current state. */
  snapshot(since = 0): ProgressSnapshot {
    return {
      op: this.id,
      events: this.events.filter((e) => e.seq > since),
      percent: this.percentValue,
      message: this.messageValue,
      level: this.levelValue,
      done: this.doneValue,
      ok: this.okValue,
      title: this.title,
      origin: this.origin,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
    };
  }
}

export class ProgressHub {
  private readonly trackers = new Map<string, ProgressTracker>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly maxTrackers: number;

  constructor(now: () => number = () => Date.now(), maxAgeMs = 10 * 60_000, maxTrackers = 100) {
    this.now = now;
    this.maxAgeMs = maxAgeMs;
    this.maxTrackers = maxTrackers;
  }

  start(id: string, meta: ProgressMeta = {}): ProgressTracker {
    this.prune();
    this.trackers.delete(id);
    const tracker = new ProgressTracker(id, this.now, meta);
    this.trackers.set(id, tracker);
    while (this.trackers.size > this.maxTrackers) {
      const oldest = this.trackers.keys().next().value;
      if (oldest === undefined) break;
      this.trackers.delete(oldest);
    }
    return tracker;
  }

  get(id: string): ProgressTracker | undefined {
    this.prune();
    return id ? this.trackers.get(id) : undefined;
  }

  snapshot(id: string, since = 0): ProgressSnapshot {
    const tracker = this.get(id);
    if (!tracker) {
      return {
        op: id,
        events: [],
        percent: 0,
        message: "Kein Fortschritt gefunden.",
        level: "info",
        done: true,
        ok: false,
        title: "",
        origin: "",
        startedAt: 0,
        updatedAt: 0,
      };
    }
    return tracker.snapshot(since);
  }

  /** All trackers of one origin (or all), oldest first. */
  list(origin?: string): ProgressSnapshot[] {
    this.prune();
    return [...this.trackers.values()]
      .filter((tracker) => !origin || tracker.origin === origin)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((tracker) => tracker.snapshot());
  }

  private prune(): void {
    const cutoff = this.now() - this.maxAgeMs;
    for (const [id, tracker] of this.trackers) {
      if (tracker.updatedAt < cutoff) this.trackers.delete(id);
    }
  }
}

/** The progress tracker of the current HTTP request. */
export const progressStorage = new AsyncLocalStorage<ProgressTracker | null>();

/** Add a progress event to the current request, if the client asked for progress. */
export function report(percent: number, message: string, level: ProgressLevel = "step", detail?: string): void {
  progressStorage.getStore()?.push(percent, message, level, detail);
}
