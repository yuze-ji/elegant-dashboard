import { Menu, Notice, TFile, setIcon } from "obsidian";
import { ChapterProgress, CourseProgress, daysSince, scanCourses } from "../courses";
import { fmtDuration, readingByPath } from "../reading";
import { Ctx, card, empty } from "../ui";

const STATUSES: { key: string; emoji: string }[] = [
  { key: "已掌握", emoji: "✅" },
  { key: "需复习", emoji: "🔁" },
  { key: "学习中", emoji: "📖" },
  { key: "未开始", emoji: "⬜" },
];

function ago(ms: number, cn: boolean): string {
  if (!ms) return cn ? "从未" : "never";
  const days = daysSince(ms);
  if (days <= 0) return cn ? "今天" : "today";
  if (days === 1) return cn ? "昨天" : "yesterday";
  return cn ? `${days} 天前` : `${days}d ago`;
}

/** Fill by mastery when any status is set, else by checked checklist items. */
function progressBar(parent: HTMLElement, p: ChapterProgress | CourseProgress, cn: boolean): string {
  const wrap = parent.createDiv({ cls: "ed-course-bar" });
  let ratio: number | null = null;
  let label = "";
  if (p.mastery !== null) {
    ratio = p.mastery;
    label = `${Math.round(p.mastery * 100)}%`;
    wrap.setAttr("title", cn ? "按掌握程度（status）计算" : "From status (mastery)");
    wrap.addClass("is-mastery");
  } else if (p.tasksTotal > 0) {
    ratio = p.tasksDone / p.tasksTotal;
    label = `${p.tasksDone}/${p.tasksTotal}`;
    wrap.setAttr("title", cn ? "按已勾选的清单计算" : "From checked checklist items");
  } else {
    wrap.addClass("is-none");
  }
  if (ratio !== null) wrap.createDiv({ cls: "ed-course-bar-fill" }).style.width = `${Math.round(ratio * 100)}%`;
  return label;
}

function openLink(parent: HTMLElement, ctx: Ctx, text: string, file: TFile | null, cls: string) {
  const a = parent.createEl("a", { cls, text });
  if (file) {
    a.setAttr("aria-label", file.path);
    a.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void ctx.app.workspace.getLeaf("tab").openFile(file);
    };
  }
  return a;
}

/** Sets `status` on every note of a chapter (index / overview notes excepted). */
async function markChapter(ctx: Ctx, ch: ChapterProgress, status: string | null, cn: boolean) {
  const files = ch.files.filter((f) => ctx.app.metadataCache.getFileCache(f)?.frontmatter?.type !== "index");
  for (const f of files) {
    await ctx.app.fileManager.processFrontMatter(f, (fm) => {
      fm.status = status ?? "";
    });
  }
  new Notice(
    cn
      ? `${ch.name}：${files.length} 篇已标为「${status ?? "未标"}」`
      : `${ch.name}: ${files.length} notes set to "${status ?? "unset"}"`
  );
}

function statusMenu(btn: HTMLElement, ctx: Ctx, ch: ChapterProgress, cn: boolean) {
  btn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    for (const s of STATUSES) {
      menu.addItem((i) =>
        i.setTitle(`${s.emoji} ${cn ? "整章标为" : "Mark chapter"} ${s.key}`).onClick(() => void markChapter(ctx, ch, s.key, cn))
      );
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle(cn ? "清除标记" : "Clear").onClick(() => void markChapter(ctx, ch, null, cn)));
    menu.showAtMouseEvent(e);
  };
}

export function renderCourses(parent: HTMLElement, ctx: Ctx) {
  const { settings } = ctx;
  const cn = settings.lang === "cn";
  const root = card(parent, `🎓 ${cn ? "课程进度" : "Course progress"}`);
  root.addClass("ed-courses");

  const reading = readingByPath(settings.readingLog);
  const courses: CourseProgress[] = scanCourses(
    ctx.app,
    settings.coursesRoot,
    [settings.vocabNotesFolder, settings.weeklyReportFolder],
    reading
  );
  if (courses.length === 0) {
    empty(root, cn ? `「${settings.coursesRoot}」下没有课程文件夹` : `No course folders under "${settings.coursesRoot}"`);
    return;
  }

  const weekTotal = courses.reduce((s, c) => s + c.readWeek, 0);
  if (settings.readingTrackEnabled) {
    root.createDiv({
      cls: "ed-course-summary",
      text: cn ? `📖 近 7 天阅读课程 ${fmtDuration(weekTotal, cn)}` : `📖 ${fmtDuration(weekTotal, cn)} reading in the last 7 days`,
    });
  }

  const list = root.createDiv({ cls: "ed-course-list" });
  for (const c of courses) {
    const cold = daysSince(c.lastActive) >= settings.courseColdDays;
    const det = list.createEl("details", { cls: "ed-course" });
    if (cold) det.addClass("is-cold");
    const sum = det.createEl("summary", { cls: "ed-course-head" });
    openLink(sum, ctx, c.name, c.entry, "ed-course-name");
    const meta = sum.createSpan({ cls: "ed-course-meta" });
    const bits = [cn ? `${c.notes} 篇` : `${c.notes} notes`];
    if (c.exercises) bits.push(cn ? `${c.exercises} 题` : `${c.exercises} exercises`);
    if (c.readWeek >= 60) bits.push(cn ? `本周读 ${fmtDuration(c.readWeek, cn)}` : `${fmtDuration(c.readWeek, cn)} this week`);
    bits.push(ago(c.lastActive, cn));
    meta.setText(bits.join(" · "));
    if (cold) sum.createSpan({ cls: "ed-course-cold", text: cn ? "🧊 冷却中" : "🧊 cooling" });

    const p = det.createDiv({ cls: "ed-course-progress" });
    const label = progressBar(p, c, cn);
    if (label) p.createSpan({ cls: "ed-course-count", text: label });

    const st = c.status;
    if (STATUSES.some((s) => st[s.key])) {
      const chips = det.createDiv({ cls: "ed-course-status" });
      for (const s of STATUSES) {
        if (st[s.key]) chips.createSpan({ cls: "ed-course-chip", text: `${s.emoji} ${s.key} ${st[s.key]}` });
      }
      const unset = c.notes - STATUSES.reduce((n, s) => n + (st[s.key] ?? 0), 0);
      if (unset) chips.createSpan({ cls: "ed-course-chip is-faint", text: cn ? `未标 ${unset}` : `${unset} unset` });
    }

    const chs = det.createDiv({ cls: "ed-course-chapters" });
    if (c.chapters.length === 0) chs.createDiv({ cls: "ed-course-ch-empty", text: "—" });
    for (const ch of c.chapters) {
      const row = chs.createDiv({ cls: "ed-course-ch" });
      if (daysSince(ch.lastActive) >= settings.courseColdDays) row.addClass("is-cold");
      openLink(row, ctx, ch.name.replace(/_/g, " "), ch.entry, "ed-course-ch-name");
      const lbl = progressBar(row, ch, cn);
      row.createSpan({ cls: "ed-course-count", text: lbl || (cn ? `${ch.notes} 篇` : `${ch.notes}`) });
      row.createSpan({ cls: "ed-course-read", text: ch.readTotal >= 60 ? fmtDuration(ch.readTotal, cn) : "" });
      row.createSpan({ cls: "ed-course-ago", text: ago(ch.lastActive, cn) });
      const btn = row.createEl("button", { cls: "ed-icon-btn ed-course-mark" });
      setIcon(btn, "check-check");
      btn.setAttr("aria-label", cn ? "标记整章掌握程度" : "Mark chapter status");
      statusMenu(btn, ctx, ch, cn);
    }
  }
}

