import { App, TFile, TFolder } from "obsidian";
import { ReadingStats } from "./reading";

/**
 * Course progress, read straight from the folder layout — no frontmatter
 * required. Every direct subfolder of the courses root is a course (a
 * wrapper folder holding nothing but one subfolder, like
 * `Subject/Course A`, is looked through). Inside a course,
 * each subfolder is a chapter; loose notes are grouped by their leading
 * number (`2.3-可逆性.md` → chapter 2), the rest under "—".
 *
 * Progress is the share of checked `- [x]` items in the chapter's notes
 * (the to-do lists at the end of each chapter README); a chapter without
 * any checkboxes just shows its note count and when it was last touched.
 */
export interface ChapterProgress {
  name: string;
  /** Note to open when the chapter is clicked (README / index if present). */
  entry: TFile | null;
  notes: number;
  tasksDone: number;
  tasksTotal: number;
  /** ms epoch of the most recently modified note. */
  lastEdit: number;
  /** Reading time (seconds) all-time / last 7 days, and last day read. */
  readTotal: number;
  readWeek: number;
  lastRead: number;
  /** Max of lastEdit and lastRead — "last studied". */
  lastActive: number;
  /** Notes per `status:` value; "" = unset. */
  status: Record<string, number>;
  /** 0..1 mastery from status (已掌握 1, 需复习 .6, 学习中 .4, 未开始 0) over notes that have one; null = none set. */
  mastery: number | null;
  files: TFile[];
}

export interface CourseProgress {
  name: string;
  path: string;
  entry: TFile | null;
  chapters: ChapterProgress[];
  notes: number;
  tasksDone: number;
  tasksTotal: number;
  lastEdit: number;
  /** Notes modified in the last 7 days. */
  editedThisWeek: number;
  /** Notes with `type: exercise` / `exercises`. */
  exercises: number;
  mastery: number | null;
  readTotal: number;
  readWeek: number;
  lastActive: number;
  status: Record<string, number>;
}

function mdFilesUnder(folder: TFolder): TFile[] {
  const out: TFile[] = [];
  const walk = (f: TFolder) => {
    for (const c of f.children) {
      if (c instanceof TFolder) walk(c);
      else if (c instanceof TFile && c.extension === "md") out.push(c);
    }
  };
  walk(folder);
  return out;
}

/** README / INDEX / a note named like the folder, else the first note. */
function pickEntry(files: TFile[], folderName: string): TFile | null {
  const pref = (f: TFile) => {
    const b = f.basename.toLowerCase();
    if (b === "readme" || b === "index") return 0;
    if (f.basename === folderName) return 1;
    return 2;
  };
  // Prefer the shallowest such note.
  const sorted = [...files].sort(
    (a, b) => pref(a) - pref(b) || a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path)
  );
  return sorted[0] ?? null;
}

export const STATUS_WEIGHT: Record<string, number> = { 已掌握: 1, 需复习: 0.6, 学习中: 0.4, 未开始: 0 };
type Reading = Map<string, ReadingStats>;

function chapterOf(app: App, name: string, files: TFile[], entryFolder: string, reading: Reading): ChapterProgress {
  let done = 0;
  let total = 0;
  let last = 0;
  let readTotal = 0;
  let readWeek = 0;
  let lastRead = 0;
  let wSum = 0;
  let wN = 0;
  const status: Record<string, number> = {};
  for (const f of files) {
    last = Math.max(last, f.stat.mtime);
    const r = reading.get(f.path);
    if (r) {
      readTotal += r.total;
      readWeek += r.week;
      lastRead = Math.max(lastRead, r.lastDay);
    }
    const st = String(app.metadataCache.getFileCache(f)?.frontmatter?.status ?? "").trim();
    status[st] = (status[st] ?? 0) + 1;
    if (st in STATUS_WEIGHT) {
      wSum += STATUS_WEIGHT[st];
      wN++;
    }
    for (const li of app.metadataCache.getFileCache(f)?.listItems ?? []) {
      if (li.task === undefined) continue;
      total++;
      if (li.task !== " ") done++;
    }
  }
  return {
    name,
    entry: pickEntry(files, entryFolder),
    notes: files.length,
    tasksDone: done,
    tasksTotal: total,
    lastEdit: last,
    readTotal,
    readWeek,
    lastRead,
    lastActive: Math.max(last, lastRead),
    status,
    mastery: wN ? wSum / wN : null,
    files,
  };
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function scanCourses(app: App, root: string, exclude: string[], reading: Reading = new Map()): CourseProgress[] {
  const rootFolder = app.vault.getAbstractFileByPath(root.replace(/\/+$/, ""));
  if (!(rootFolder instanceof TFolder)) return [];
  const excluded = (p: string) => exclude.some((e) => e && (p === e || p.startsWith(e + "/")));
  const weekAgo = Date.now() - 7 * 86_400_000;
  const courses: CourseProgress[] = [];

  for (const child of rootFolder.children) {
    if (!(child instanceof TFolder) || excluded(child.path)) continue;
    // Look through wrapper folders that hold only a single subfolder.
    let folder: TFolder = child;
    for (;;) {
      const subs = folder.children.filter((c) => c instanceof TFolder) as TFolder[];
      const notes = folder.children.filter((c) => c instanceof TFile && c.extension === "md");
      if (subs.length === 1 && notes.length === 0) folder = subs[0];
      else break;
    }
    const all = mdFilesUnder(folder).filter((f) => !excluded(f.path));
    if (all.length === 0) continue;

    const chapters: ChapterProgress[] = [];
    for (const sub of folder.children) {
      if (!(sub instanceof TFolder) || excluded(sub.path)) continue;
      const files = mdFilesUnder(sub);
      if (files.length) chapters.push(chapterOf(app, sub.name, files, sub.name, reading));
    }
    const groups = new Map<string, TFile[]>();
    for (const c of folder.children) {
      if (!(c instanceof TFile) || c.extension !== "md") continue;
      const m = /^(\d+)[.\-_ ]/.exec(c.basename);
      const key = m ? m[1] : "—";
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(c);
    }
    // Loose notes only become chapters when they actually number themselves;
    // a course's lone README/INDEX is its entry, not a chapter.
    if (groups.size > 1 || (groups.size === 1 && !groups.has("—"))) {
      for (const [key, files] of groups) {
        chapters.push(chapterOf(app, key === "—" ? "—" : `${key}`, files, "", reading));
      }
    }
    chapters.sort((a, b) => natural(a.name, b.name));

    const whole = chapterOf(app, folder.name, all, folder.name, reading);
    const exercises = all.filter((f) => {
      const ty = app.metadataCache.getFileCache(f)?.frontmatter?.type;
      return ty === "exercise" || ty === "exercises";
    }).length;
    courses.push({
      status: whole.status,
      mastery: whole.mastery,
      readTotal: whole.readTotal,
      readWeek: whole.readWeek,
      lastActive: whole.lastActive,
      name: folder.name,
      path: folder.path,
      entry: whole.entry,
      chapters,
      notes: whole.notes,
      tasksDone: whole.tasksDone,
      tasksTotal: whole.tasksTotal,
      lastEdit: whole.lastEdit,
      editedThisWeek: all.filter((f) => f.stat.mtime >= weekAgo).length,
      exercises,
    });
  }
  // Most recently studied first.
  return courses.sort((a, b) => b.lastActive - a.lastActive);
}

export function daysSince(ms: number): number {
  return Math.floor((Date.now() - ms) / 86_400_000);
}
