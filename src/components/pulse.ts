import { ActivityData, TaskItem } from "../types";
import { Ctx, HoverTooltip } from "../ui";
import { setIcon } from "obsidian";
import { MonthlyReportModal } from "./monthly";
import { addDays, eachDay, startOfDay, toKey } from "../dates";
import { LineGeometry, drawLineChart, lineHitTest, themeColors } from "../charts";

/**
 * Knowledge Pulse — folds every tracked behaviour into one daily
 * "contribution score", so different kinds of work become comparable over
 * time. Weights live in one table so they are easy to tune.
 */
export const PULSE_WEIGHTS = {
  focusPer5Min: 1, // every 5 focused minutes
  taskDone: 2,
  noteCreated: 2,
  noteModified: 0.5,
  habitCheck: 1,
  vocabAdded: 0.5,
  vocabReviewed: 0.1,
  memo: 0.5,
  /** Daily ceiling for note points (new + edits): bulk imports or syncs
   *  touch hundreds of files at once and would otherwise dwarf real work. */
  notesDailyCap: 15,
};

export type PulseRange = "7" | "30" | "90" | "year" | "365";

export interface DayScore {
  date: string;
  score: number;
  parts: {
    focus: number;
    tasks: number;
    created: number;
    modified: number;
    habits: number;
    vocabAdded: number;
    vocabReviewed: number;
    memos: number;
  };
  /** Raw counts behind the points, for the tooltip. */
  raw: { focusMin: number; tasks: number; created: number; modified: number; habits: number; vocab: number; memos: number };
  /** Note points were clipped by notesDailyCap. */
  capped: boolean;
}

/** Score for every day in [from, to], inclusive. */
export function computeScores(
  ctx: Ctx,
  activity: ActivityData,
  tasks: TaskItem[],
  from: Date,
  to: Date
): DayScore[] {
  const s = ctx.settings;
  const W = PULSE_WEIGHTS;
  const doneByDay: Record<string, number> = {};
  for (const t of tasks) {
    if (t.done && t.doneDate) doneByDay[t.doneDate] = (doneByDay[t.doneDate] || 0) + 1;
  }
  const memoByDay: Record<string, number> = {};
  for (const m of s.memos || []) {
    const k = toKey(new Date(m.createdAt));
    memoByDay[k] = (memoByDay[k] || 0) + 1;
  }
  return eachDay(from, to).map((d) => {
    const focus = s.focusLog[d] || 0;
    const taskN = doneByDay[d] || 0;
    // From the day the plugin started logging, trust its own record; before
    // that, fall back to file times (which syncs can distort).
    const rec = s.noteLogSince && d >= s.noteLogSince ? s.noteLog?.[d] : undefined;
    const useLog = !!s.noteLogSince && d >= s.noteLogSince;
    const created = useLog ? rec?.created.length ?? 0 : (activity.created[d] || []).length;
    // A created note also counts as modified that day; don't pay twice.
    const modified = useLog
      ? rec?.edited.length ?? 0
      : Math.max(0, (activity.modified[d] || 0) - created);
    let habits = 0;
    for (const h of s.habits) if (s.habitLog[h.id]?.[d]) habits++;
    const v = s.vocabLog[d];
    const notesRaw = created * W.noteCreated + modified * W.noteModified;
    const capped = notesRaw > W.notesDailyCap;
    const k = capped ? W.notesDailyCap / notesRaw : 1;
    const parts = {
      focus: (focus / 5) * W.focusPer5Min,
      tasks: taskN * W.taskDone,
      created: created * W.noteCreated * k,
      modified: modified * W.noteModified * k,
      habits: habits * W.habitCheck,
      vocabAdded: (v?.added || 0) * W.vocabAdded,
      vocabReviewed: (v?.reviewed || 0) * W.vocabReviewed,
      memos: (memoByDay[d] || 0) * W.memo,
    };
    const score = Object.values(parts).reduce((a, b) => a + b, 0);
    const raw = {
      focusMin: focus,
      tasks: taskN,
      created,
      modified,
      habits,
      vocab: (v?.added || 0) + (v?.reviewed || 0),
      memos: memoByDay[d] || 0,
    };
    return { date: d, score: Math.round(score * 10) / 10, parts, raw, capped };
  });
}

function rangeBounds(range: PulseRange): { from: Date; to: Date } {
  const to = startOfDay(new Date());
  if (range === "year") return { from: new Date(to.getFullYear(), 0, 1), to };
  const n = range === "365" ? 365 : Number(range);
  return { from: addDays(to, -(n - 1)), to };
}

/**
 * Period-over-period change. A percentage only reads well against a solid
 * base: against a near-empty previous period ("+1275%") it is noise, so
 * small bases or huge swings fall back to the absolute difference.
 */
export function changeLabel(
  cur: number,
  prev: number,
  unit: string
): { up: boolean; text: string } | null {
  if (cur === 0 && prev === 0) return null;
  const diff = Math.round((cur - prev) * 10) / 10;
  const arrow = diff >= 0 ? "↑" : "↓";
  if (prev < 10 || Math.abs((cur - prev) / prev) > 3) {
    return { up: diff >= 0, text: `${arrow} ${diff >= 0 ? "+" : "−"}${Math.abs(diff)} ${unit}` };
  }
  const pct = Math.round(((cur - prev) / prev) * 100);
  return { up: pct >= 0, text: `${arrow} ${Math.abs(pct)}%` };
}

const sum = (xs: DayScore[]) => xs.reduce((a, b) => a + b.score, 0);
const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString();

export function renderPulse(
  parent: HTMLElement,
  ctx: Ctx,
  activity: ActivityData,
  tasks: TaskItem[]
) {
  const cn = ctx.settings.lang === "cn";
  const L = cn
    ? {
        title: "知识脉冲概览",
        total: "累计贡献分",
        avg: "日均",
        unit: "分",
        vsPrev: (n: number) => `比前 ${n} 天`,
        today: "今天",
        ranges: { "7": "近 7 天", "30": "近 30 天", "90": "近 90 天", year: "今年", "365": "近一年" },
        avgLine: "有记录日均",
        table: "以表格查看",
        rows: "行",
        cols: ["日期", "总分", "专注", "任务", "新笔记", "编辑", "习惯", "生词"],
      }
    : {
        title: "Knowledge pulse",
        total: "Total contribution",
        avg: "Daily avg",
        unit: "pts",
        vsPrev: (n: number) => `vs previous ${n} days`,
        today: "Today",
        ranges: { "7": "7 days", "30": "30 days", "90": "90 days", year: "This year", "365": "1 year" },
        avgLine: "avg of active days",
        table: "View as table",
        rows: "rows",
        cols: ["Date", "Total", "Focus", "Tasks", "New", "Edits", "Habits", "Vocab"],
      };

  const root = parent.createDiv({ cls: "ed-card ed-pulse" });
  const head = root.createDiv({ cls: "ed-pulse-head" });
  // The section header already names the panel: the card opens straight
  // on the numbers (KPI strip, left) and the range switch (right).
  const kpis = head.createDiv({ cls: "ed-pulse-kpis" });
  const headRight = head.createDiv({ cls: "ed-pulse-headright" });
  const tabs = headRight.createDiv({ cls: "ed-pulse-ranges" });
  const reportBtn = headRight.createEl("button", { cls: "ed-pulse-report" });
  setIcon(reportBtn.createSpan({ cls: "ed-nav-icon" }), "file-bar-chart");
  reportBtn.createSpan({ text: cn ? "月报" : "Monthly" });
  reportBtn.onclick = () => new MonthlyReportModal(ctx.app, ctx, activity, tasks, ctx.settings).open();
  const body = root.createDiv();

  const tooltip = new HoverTooltip(ctx.onCleanup);
  let range = (ctx.settings.pulseRange || "30") as PulseRange;

  const draw = () => {
    tabs.empty();
    (["7", "30", "90", "year", "365"] as PulseRange[]).forEach((r) => {
      const b = tabs.createEl("button", { cls: "ed-pulse-range", text: L.ranges[r] });
      if (r === range) b.addClass("is-active");
      b.onclick = () => {
        range = r;
        ctx.settings.pulseRange = r;
        void ctx.save();
        draw();
      };
    });

    body.empty();
    kpis.empty();
    const { from, to } = rangeBounds(range);
    const days = computeScores(ctx, activity, tasks, from, to);
    const n = days.length;
    const prev = computeScores(ctx, activity, tasks, addDays(from, -n), addDays(from, -1));
    const total = sum(days);
    const prevTotal = sum(prev);
    const avg = total / n;
    const activeDays = days.filter((d) => d.score > 0);
    const activeAvg = activeDays.length ? total / activeDays.length : 0;
    const todayScore = days[n - 1]?.score ?? 0;

    const kpi = (label: string, value: string, unit = "", cls = "") => {
      const k = kpis.createDiv({ cls: `ed-pulse-kpi ${cls}` });
      k.createDiv({ cls: "ed-pulse-label", text: label });
      const v = k.createDiv({ cls: "ed-pulse-big" });
      v.createSpan({ text: value });
      if (unit) v.createSpan({ cls: "ed-pulse-unit", text: ` ${unit}` });
      return k;
    };
    const kTotal = kpi(L.total, fmt(total), L.unit, "is-main");
    const ch = changeLabel(total, prevTotal, L.unit);
    if (ch) {
      const chip = kTotal.createDiv({
        cls: `ed-pulse-chip ${ch.up ? "is-up" : "is-down"}`,
        text: `${ch.text} ${L.vsPrev(n)}`,
      });
      chip.title = `${fmt(prevTotal)} → ${fmt(total)}`;
    }
    kpi(L.avg, fmt(avg), L.unit);
    kpi(L.today, fmt(todayScore), L.unit);

    // chart (left) | review metrics 2×2 (right)
    const main = body.createDiv({ cls: "ed-pulse-main" });
    const chartCol = main.createDiv({ cls: "ed-pulse-chartcol" });
    const metricsCol = main.createDiv({ cls: "ed-pulse-metricscol" });

    // ---- line chart
    const wrap = chartCol.createDiv({ cls: "ed-pulse-chart" });
    const canvas = wrap.createEl("canvas");
    const labels = days.map((d) => `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8))}`);
    const values = days.map((d) => d.score);
    const colors = themeColors();
    let geo: LineGeometry | null = null;
    let hover = -1;
    const paint = () => {
      const w = Math.max(260, wrap.clientWidth || 600);
      geo = drawLineChart(canvas, w, Math.max(180, wrap.clientHeight || 200), { labels, values, color: "#6B8BD6", colors }, hover);
      // average guide line
      if (geo && activeAvg > 0) {
        const c = canvas.getContext("2d")!;
        const max = Math.max(...geo.points.map((p, i) => (values[i] > 0 ? values[i] : 0)));
        const p = geo.points.find((_, i) => values[i] === max);
        if (p && max > 0) {
          const base = geo.plot.top + geo.plot.height;
          const y = base - ((base - p.y) * activeAvg) / max;
          c.save();
          c.setLineDash([4, 4]);
          c.strokeStyle = colors.muted;
          c.beginPath();
          c.moveTo(geo.plot.left, y);
          c.lineTo(geo.plot.left + geo.plot.width, y);
          c.stroke();
          c.restore();
        }
      }
    };
    paint();
    const ro = new ResizeObserver(() => paint());
    ro.observe(wrap);
    ctx.onCleanup(() => ro.disconnect());
    canvas.addEventListener("mousemove", (e) => {
      const r = canvas.getBoundingClientRect();
      const i = lineHitTest(geo, e.clientX - r.left);
      if (i !== hover) {
        hover = i;
        paint();
      }
      if (i < 0) return tooltip.hide();
      const d = days[i];
      const p = d.parts;
      const q = d.raw;
      const u = L.unit;
      const lines = [`${d.date}  ·  ${fmt(d.score)} ${u}`];
      if (q.focusMin) lines.push(cn ? `⏱️ 专注 ${q.focusMin} 分钟 · ${fmt(p.focus)} ${u}` : `⏱️ Focus ${q.focusMin} min · ${fmt(p.focus)} ${u}`);
      if (q.tasks) lines.push(cn ? `✅ 完成 ${q.tasks} 个任务 · ${fmt(p.tasks)} ${u}` : `✅ ${q.tasks} tasks done · ${fmt(p.tasks)} ${u}`);
      if (q.created || q.modified)
        lines.push(
          (cn ? `📝 新建 ${q.created} · 编辑 ${q.modified} 篇 · ` : `📝 ${q.created} new · ${q.modified} edited · `) +
            `${fmt(p.created + p.modified)} ${u}` +
            (d.capped ? (cn ? `（已封顶 ${PULSE_WEIGHTS.notesDailyCap}）` : ` (capped at ${PULSE_WEIGHTS.notesDailyCap})`) : "")
        );
      if (q.habits) lines.push(cn ? `🔥 打卡 ${q.habits} 个习惯 · ${fmt(p.habits)} ${u}` : `🔥 ${q.habits} habits · ${fmt(p.habits)} ${u}`);
      if (q.memos) lines.push(cn ? `🪶 速记 ${q.memos} 条 · ${fmt(p.memos)} ${u}` : `🪶 ${q.memos} memos · ${fmt(p.memos)} ${u}`);
      if (q.vocab) lines.push(cn ? `🌍 生词 ${q.vocab} 次 · ${fmt(p.vocabAdded + p.vocabReviewed)} ${u}` : `🌍 Vocab ${q.vocab} · ${fmt(p.vocabAdded + p.vocabReviewed)} ${u}`);
      tooltip.el.empty();
      lines.forEach((l) => tooltip.el.createDiv({ text: l }));
      tooltip.show();
      tooltip.move(e);
    });
    canvas.addEventListener("mouseleave", () => {
      hover = -1;
      paint();
      tooltip.hide();
    });
    chartCol.createDiv({ cls: "ed-pulse-legend", text: `- - - ${L.avgLine} ${fmt(activeAvg)}` });

    // ---- review metrics (2×2 on narrow, 4 in a row on wide)
    renderMetrics(metricsCol, ctx, cn, days, prev, computeScores(ctx, activity, tasks, addDays(to, -729), to));

    // ---- table
    const det = chartCol.createEl("details", { cls: "ed-pulse-table" });
    det.createEl("summary", { text: `${L.table} · ${n} ${L.rows}` });
    const tbl = det.createEl("table");
    const hr = tbl.createEl("tr");
    L.cols.forEach((c) => hr.createEl("th", { text: c }));
    [...days].reverse().forEach((d) => {
      const tr = tbl.createEl("tr");
      const p = d.parts;
      [
        d.date,
        fmt(d.score),
        fmt(p.focus),
        fmt(p.tasks),
        fmt(p.created),
        fmt(p.modified),
        fmt(p.habits),
        fmt(p.vocabAdded + p.vocabReviewed),
      ].forEach((v) => tr.createEl("td", { text: v }));
    });
  };
  draw();
}

/** Longest run of consecutive days with score > 0. */
function longestStreak(all: DayScore[]): number {
  let best = 0;
  let run = 0;
  for (const d of all) {
    run = d.score > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

/** Current run ending today — or yesterday, so an empty morning doesn't reset it. */
function currentStreak(all: DayScore[]): number {
  let i = all.length - 1;
  if (i >= 0 && all[i].score === 0) i--;
  let run = 0;
  for (; i >= 0 && all[i].score > 0; i--) run++;
  return run;
}

function renderMetrics(
  parent: HTMLElement,
  ctx: Ctx,
  cn: boolean,
  days: DayScore[],
  prev: DayScore[],
  history: DayScore[]
) {
  const grid = parent.createDiv({ cls: "ed-pulse-metrics" });
  const tile = (title: string) => {
    const t = grid.createDiv({ cls: "ed-metric" });
    t.createDiv({ cls: "ed-metric-title", text: title });
    return t;
  };
  const delta = (host: HTMLElement, diff: number, unit: string) => {
    if (diff === 0) return;
    host.createSpan({
      cls: `ed-metric-delta ${diff > 0 ? "is-up" : "is-down"}`,
      text: `${diff > 0 ? "+" : ""}${Math.round(diff * 10) / 10} ${unit}`,
    });
  };
  const n = days.length;

  // 1. Active days — ring
  {
    const active = days.filter((d) => d.score > 0).length;
    const prevActive = prev.filter((d) => d.score > 0).length;
    const t = tile(cn ? "活跃天数" : "Active days");
    delta(t.querySelector(".ed-metric-title") as HTMLElement, active - prevActive, cn ? "天" : "d");
    const row = t.createDiv({ cls: "ed-metric-row" });
    const ratio = n ? active / n : 0;
    const R = 15;
    const C = 2 * Math.PI * R;
    const NS = "http://www.w3.org/2000/svg";
    const svg = row.appendChild(document.createElementNS(NS, "svg"));
    svg.setAttribute("class", "ed-metric-ring");
    svg.setAttribute("viewBox", "0 0 40 40");
    for (const cls of ["bg", "fg"]) {
      const c = svg.appendChild(document.createElementNS(NS, "circle"));
      c.setAttribute("cx", "20");
      c.setAttribute("cy", "20");
      c.setAttribute("r", String(R));
      c.setAttribute("class", cls);
      if (cls === "fg") {
        c.setAttribute("stroke-dasharray", `${C * ratio} ${C}`);
        c.setAttribute("transform", "rotate(-90 20 20)");
      }
    }
    const txt = row.createDiv();
    const big = txt.createDiv({ cls: "ed-metric-big" });
    big.createSpan({ text: String(active) });
    big.createSpan({ cls: "ed-metric-unit", text: ` / ${n}` });
    txt.createDiv({ cls: "ed-metric-sub", text: cn ? `${Math.round(ratio * 100)}% 有产出` : `${Math.round(ratio * 100)}% of days` });
  }

  // 2. Streak — current vs longest
  {
    const cur = currentStreak(history);
    const best = longestStreak(history);
    const t = tile(cn ? "当前连续" : "Current streak");
    const big = t.createDiv({ cls: "ed-metric-big" });
    big.createSpan({ text: String(cur) });
    big.createSpan({ cls: "ed-metric-unit", text: cn ? " 天" : " d" });
    const bar = t.createDiv({ cls: "ed-metric-bar" });
    bar.createDiv({ cls: "ed-metric-bar-fill" }).style.width = `${best ? (cur / best) * 100 : 0}%`;
    t.createDiv({ cls: "ed-metric-sub", text: cn ? `最长 ${best} 天` : `Best ${best} d · 2 yrs` });
  }

  // 3. Invested — focus hours, tasks, notes
  {
    const sumRaw = (xs: DayScore[], k: keyof DayScore["raw"]) => xs.reduce((a, d) => a + d.raw[k], 0);
    const focusH = sumRaw(days, "focusMin") / 60;
    const prevH = sumRaw(prev, "focusMin") / 60;
    const t = tile(cn ? "投入" : "Invested");
    delta(t.querySelector(".ed-metric-title") as HTMLElement, Math.round((focusH - prevH) * 10) / 10, cn ? "小时" : "h");
    const items: Array<[string, number, string, string]> = [
      [cn ? "专注" : "Focus", Math.round(focusH * 10) / 10, cn ? "小时" : "h", "#E9A46A"],
      [cn ? "任务" : "Tasks", sumRaw(days, "tasks"), cn ? "个" : "", "#6B8BD6"],
      [cn ? "新笔记" : "Notes", sumRaw(days, "created"), cn ? "篇" : "", "#7FB89A"],
    ];
    const max = Math.max(1, ...items.map((i) => i[1]));
    for (const [label, v, unit, color] of items) {
      const r = t.createDiv({ cls: "ed-metric-line" });
      r.createSpan({ cls: "ed-metric-line-label", text: label });
      const b = r.createDiv({ cls: "ed-metric-line-bar" }).createDiv();
      b.style.width = `${(v / max) * 100}%`;
      b.style.background = color;
      r.createSpan({ cls: "ed-metric-line-val", text: `${v} ${unit}` });
    }
  }

  // 4. Best day
  {
    const best = days.reduce<DayScore | null>((a, d) => (!a || d.score > a.score ? d : a), null);
    const t = tile(cn ? "最高的一天" : "Best day");
    const big = t.createDiv({ cls: "ed-metric-big" });
    big.createSpan({ text: best && best.score > 0 ? String(best.score) : "—" });
    big.createSpan({ cls: "ed-metric-unit", text: cn ? " 分" : " pts" });
    if (best && best.score > 0) {
      const m = Number(best.date.slice(5, 7));
      const d = Number(best.date.slice(8));
      const top = (Object.entries(best.parts) as Array<[string, number]>).sort((a, b) => b[1] - a[1])[0];
      const names: Record<string, string> = cn
        ? { focus: "专注", tasks: "任务", created: "新笔记", modified: "编辑", habits: "习惯", vocabAdded: "生词", vocabReviewed: "复习", memos: "速记" }
        : { focus: "focus", tasks: "tasks", created: "new notes", modified: "edits", habits: "habits", vocabAdded: "vocab", vocabReviewed: "review", memos: "memos" };
      t.createDiv({ cls: "ed-metric-sub", text: cn ? `${m}/${d} · ${names[top[0]]}` : `${m}/${d} · mostly ${names[top[0]]}` });
    }
  }
}
