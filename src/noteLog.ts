import { TAbstractFile, TFile, Vault } from "obsidian";
import { DashboardSettings } from "./types";
import { toKey } from "./dates";

/**
 * Daily note-activity log recorded by the plugin itself.
 *
 * File ctime/mtime cannot tell "I wrote this" from "git pulled it": a sync
 * rewrites both, and mtime only remembers the *last* edit. So from the day
 * this ships, the plugin counts edits as they happen:
 *   noteLog[YYYY-MM-DD] = { created: string[], edited: string[] }  (paths)
 * Bursts — many distinct files touched within a few seconds — are treated
 * as a sync / bulk operation and dropped, which is exactly the 11/24 spike.
 */
export interface NoteDayLog {
  created: string[];
  edited: string[];
}

const QUIET_MS = 4000;
const BURST_LIMIT = 8;
const KEEP_DAYS = 800;

export class NoteLogger {
  private pending = new Map<string, "created" | "edited">();
  private timer: number | null = null;

  constructor(
    private settings: () => DashboardSettings,
    private save: () => Promise<void>
  ) {}

  private excluded(path: string): boolean {
    const s = this.settings();
    const roots = [s.weeklyReportFolder, s.vocabNotesFolder].filter(Boolean);
    return roots.some((r) => path === r || path.startsWith(r + "/"));
  }

  onCreate = (f: TAbstractFile) => this.push(f, "created");
  onModify = (f: TAbstractFile) => this.push(f, "edited");

  private push(f: TAbstractFile, kind: "created" | "edited") {
    if (!(f instanceof TFile) || f.extension !== "md" || this.excluded(f.path)) return;
    // "created" wins over a later "edited" of the same file in this burst.
    if (this.pending.get(f.path) !== "created") this.pending.set(f.path, kind);
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), QUIET_MS);
  }

  async flush() {
    this.timer = null;
    const batch = this.pending;
    this.pending = new Map();
    if (batch.size === 0 || batch.size > BURST_LIMIT) return; // sync / bulk op
    const s = this.settings();
    if (!s.noteLog) s.noteLog = {};
    if (!s.noteLogSince) s.noteLogSince = toKey(new Date());
    const day = toKey(new Date());
    const log = (s.noteLog[day] ??= { created: [], edited: [] });
    let changed = false;
    for (const [path, kind] of batch) {
      const list = kind === "created" ? log.created : log.edited;
      if (kind === "edited" && log.created.includes(path)) continue;
      if (!list.includes(path)) {
        list.push(path);
        changed = true;
      }
    }
    if (!changed) return;
    // Keep the log bounded.
    const keys = Object.keys(s.noteLog).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete s.noteLog[k];
    await this.save();
  }

  register(vault: Vault, reg: (ref: ReturnType<Vault["on"]>) => void) {
    reg(vault.on("create", this.onCreate));
    reg(vault.on("modify", this.onModify));
  }
}
