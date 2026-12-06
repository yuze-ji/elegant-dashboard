import { App, MarkdownView, TAbstractFile } from "obsidian";
import { toKey } from "./dates";
import { DashboardSettings } from "./types";

/** How often the tracker samples, and how long input may pause before it stops counting. */
const SAMPLE_MS = 15_000;
const IDLE_MS = 3 * 60_000;
/** Reading logs older than this are folded away (they only feed recent stats). */
const KEEP_DAYS = 400;

/**
 * Counts time spent with a course note open — reading counts as studying even
 * though it never touches the file. A sample is only credited while the
 * Obsidian window is visible and focused, the active tab is a Markdown note
 * under the courses root, and there was some input (key, mouse, scroll) in
 * the last few minutes, so a note left open overnight earns nothing.
 *
 * Stored as `readingLog[YYYY-MM-DD][path] = seconds`.
 */
export class ReadingTracker {
  private lastInput = Date.now();
  private dirty = false;

  constructor(
    private app: App,
    private settings: () => DashboardSettings,
    private save: () => Promise<void>
  ) {}

  /** Call from any user-input event. */
  poke() {
    this.lastInput = Date.now();
  }

  sample() {
    const s = this.settings();
    if (!s.readingTrackEnabled) return;
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    if (Date.now() - this.lastInput > IDLE_MS) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    const root = s.coursesRoot.replace(/\/+$/, "");
    if (!file || !(file.path === root || file.path.startsWith(root + "/"))) return;
    const day = toKey(new Date());
    const log = (s.readingLog[day] ??= {});
    log[file.path] = (log[file.path] ?? 0) + SAMPLE_MS / 1000;
    this.dirty = true;
  }

  async flush() {
    if (!this.dirty) return;
    this.dirty = false;
    const s = this.settings();
    const cutoff = toKey(new Date(Date.now() - KEEP_DAYS * 86_400_000));
    for (const day of Object.keys(s.readingLog)) if (day < cutoff) delete s.readingLog[day];
    await this.save();
  }

  /** Keep a note's history when it is renamed or moved. */
  rename(file: TAbstractFile, oldPath: string) {
    const s = this.settings();
    let changed = false;
    for (const log of Object.values(s.readingLog)) {
      for (const p of Object.keys(log)) {
        const moved = p === oldPath ? file.path : p.startsWith(oldPath + "/") ? file.path + p.slice(oldPath.length) : null;
        if (moved) {
          log[moved] = (log[moved] ?? 0) + log[p];
          delete log[p];
          changed = true;
        }
      }
    }
    if (changed) this.dirty = true;
  }

  static readonly SAMPLE_MS = SAMPLE_MS;
}

export interface ReadingStats {
  /** Seconds, all time (within the kept window). */
  total: number;
  /** Seconds in the last 7 days. */
  week: number;
  /** ms epoch of the start of the last day it was read; 0 = never. */
  lastDay: number;
}

/** Per-path reading totals, folded from the day-keyed log once per render. */
export function readingByPath(log: Record<string, Record<string, number>>): Map<string, ReadingStats> {
  const out = new Map<string, ReadingStats>();
  const weekFrom = toKey(new Date(Date.now() - 6 * 86_400_000));
  for (const [day, files] of Object.entries(log)) {
    const dayMs = new Date(day + "T00:00:00").getTime();
    for (const [path, sec] of Object.entries(files)) {
      const r = out.get(path) ?? { total: 0, week: 0, lastDay: 0 };
      r.total += sec;
      if (day >= weekFrom) r.week += sec;
      r.lastDay = Math.max(r.lastDay, dayMs);
      out.set(path, r);
    }
  }
  return out;
}

export function fmtDuration(sec: number, cn: boolean): string {
  const m = Math.round(sec / 60);
  if (m < 60) return cn ? `${m} 分钟` : `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return cn ? (r ? `${h} 小时 ${r} 分` : `${h} 小时`) : r ? `${h}h ${r}m` : `${h}h`;
}
