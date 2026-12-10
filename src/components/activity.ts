import { ActivityData, TaskItem } from "../types";
import { DayScore, computeScores } from "./pulse";
import { Ctx, HEAT_COLORS, badge, card, heatLevel } from "../ui";
import {
  addDays,
  eachDay,
  endOfMonth,
  isoWeekday,
  startOfDay,
  startOfIsoWeek,
  startOfMonth,
  toKey,
} from "../dates";

type ViewMode = "week" | "month" | "year";

// Chunky, GitHub-heatmap-but-bigger cells rather than a dense dot grid — the
// row scrolls horizontally (see .ed-scroll), so there's no ceiling forcing
// 365 days into one screen width the way a fixed-size card would.
// Exported so the Habits timeline (a binary version of the same grid) stays
// pixel-identical without redeclaring the same three numbers.
export const CELL = 20;
export const GAP = 5;
export const STEP = CELL + GAP;

/**
 * Horizontal pitch of one week column as actually laid out — the CSS can
 * shrink the pills (the bento Overview does), so month labels must follow
 * the rendered size rather than the nominal STEP.
 */
export function measureStep(gridEl: HTMLElement): number {
  const first = gridEl.firstElementChild as HTMLElement | null;
  if (!first) return STEP;
  const w = first.getBoundingClientRect().width;
  const gap = parseFloat(getComputedStyle(gridEl).columnGap) || GAP;
  const step = w + gap;
  // A column measured at hundreds of px means the stylesheet hasn't applied
  // yet (a plugin reload races it) — fall back to the nominal pitch.
  return step >= 6 && step <= 60 ? step : STEP;
}

/**
 * Positions `.ed-month-label` spans (tagged with data-week) along the grid.
 * Runs now and again next frame, so a render that beat the stylesheet (or a
 * container-query change) still ends up with labels on the right columns.
 */
export function placeMonthLabels(monthsRow: HTMLElement, gridEl: HTMLElement) {
  const place = () => {
    const step = measureStep(gridEl);
    monthsRow.querySelectorAll<HTMLElement>(".ed-month-label").forEach((label) => {
      label.style.left = `${Number(label.dataset.week ?? 0) * step}px`;
    });
  };
  place();
  window.requestAnimationFrame(() => {
    if (gridEl.isConnected) place();
  });
}
// The month strip is already offset by the weekday gutter via CSS margin-left,
// so month labels position from 0 relative to the grid.

type HeatMetric = "edits" | "score" | "focus" | "tasks" | "created" | "vocab" | "habits";

export function renderActivity(
  parent: HTMLElement,
  ctx: Ctx,
  activity: ActivityData,
  tasks: TaskItem[] = []
) {
  const { t } = ctx;
  const cn = ctx.settings.lang === "cn";

  // ---- metric switch: what the cells are coloured by
  const METRICS: Array<[HeatMetric, string, string]> = cn
    ? [["score", "贡献分", "分"], ["edits", "文件活动", "个文件"], ["focus", "深度专注", "分钟"], ["tasks", "完成任务", "个"], ["created", "新建笔记", "篇"], ["vocab", "生词", "次"], ["habits", "习惯打卡", "个"]]
    : [["score", "Score", "pts"], ["edits", "File activity", "files"], ["focus", "Focus", "min"], ["tasks", "Tasks done", ""], ["created", "New notes", ""], ["vocab", "Vocab", ""], ["habits", "Habits", ""]];
  let metric = (ctx.settings.heatMetric || "score") as HeatMetric;
  const today0 = startOfDay(new Date());
  const scoreMap = new Map<string, DayScore>(
    computeScores(ctx, activity, tasks, addDays(today0, -400), today0).map((d) => [d.date, d])
  );
  const valueOf = (key: string): number => {
    if (metric === "edits") return activity.modified[key] || 0;
    const d = scoreMap.get(key);
    if (!d) return 0;
    switch (metric) {
      case "score": return d.score;
      case "focus": return d.raw.focusMin;
      case "tasks": return d.raw.tasks;
      case "created": return d.raw.created;
      case "vocab": return d.raw.vocab;
      case "habits": return d.raw.habits;
    }
    return 0;
  };
  // Scale against the year's 95th percentile so one outlier doesn't wash
  // every other day out to level 1.
  let scaleMax = 1;
  const rescale = () => {
    const vals: number[] = [];
    for (const k of eachDay(addDays(today0, -364), today0)) {
      const v = valueOf(k);
      if (v > 0) vals.push(v);
    }
    vals.sort((a, b) => a - b);
    scaleMax = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.95))] : 1;
  };
  const levelOf = (key: string): number => {
    const v = valueOf(key);
    if (metric === "edits") return heatLevel(v);
    if (v <= 0) return 0;
    return Math.max(1, Math.min(4, Math.ceil((v / scaleMax) * 4)));
  };
  const metricLabel = () => METRICS.find((m) => m[0] === metric)!;

  const root = card(parent, t.noteActivity);
  root.addClass("ed-activity");
  root.createDiv({ cls: "ed-divider" });
  const body = root.createDiv();

  let mode: ViewMode = "year";
  const tooltip = document.body.createDiv({ cls: "ed-tooltip" });
  ctx.onCleanup(() => tooltip.remove());

  const stats = (dates: string[]) => {
    let activeDays = 0;
    let totalFiles = 0;
    let newFiles = 0;
    for (const d of dates) {
      const c = activity.modified[d] || 0;
      // Same definition as Pulse / monthly report: any contribution that day.
      if ((scoreMap.get(d)?.score ?? 0) > 0) activeDays++;
      totalFiles += c;
      newFiles += (activity.created[d] || []).length;
    }
    return { activeDays, totalFiles, newFiles };
  };

  const renderBadges = (host: HTMLElement, dates: string[]) => {
    const row = host.createDiv({ cls: "ed-badges" });
    const s = stats(dates);
    badge(row, `${s.activeDays} ${t.activeDays}`);
    badge(row, `${s.totalFiles} ${t.fileUpdates}`);
    badge(row, `${s.newFiles} ${t.newNotes}`);
    return row;
  };

  const attachTooltip = (el: HTMLElement, dateStr: string) => {
    el.addEventListener("mouseenter", () => {
      tooltip.empty();
      const d = new Date(dateStr + "T00:00:00");
      const wk = t.weekdayFull[isoWeekday(d) - 1];
      tooltip.createDiv({
        cls: "ed-tooltip-date",
        text: `${t.formatDayTitle(d.getMonth() + 1, d.getDate())} ${wk}`,
      });
      tooltip.createDiv({
        cls: "ed-tooltip-count",
        text:
          metric === "edits"
            ? `${activity.modified[dateStr] || 0} ${t.fileActivity}`
            : `${metricLabel()[1]} ${Math.round(valueOf(dateStr) * 10) / 10} ${metricLabel()[2]}`,
      });
      const focus = ctx.settings.focusLog[dateStr] || 0;
      if (focus > 0) {
        tooltip.createDiv({
          cls: "ed-tooltip-focus",
          text: `⏱️ ${focus} ${t.minutesFocused}`,
        });
      }
      const created = activity.created[dateStr] || [];
      if (created.length > 0) {
        tooltip.createDiv({ cls: "ed-tooltip-new", text: t.added });
        created.slice(0, 6).forEach((n) =>
          tooltip.createDiv({ cls: "ed-tooltip-file", text: n })
        );
        if (created.length > 6) {
          tooltip.createDiv({ cls: "ed-tooltip-file", text: t.andMore(created.length) });
        }
      }
      tooltip.addClass("is-visible");
    });
    el.addEventListener("mousemove", (e: MouseEvent) => {
      const pad = 14;
      const w = tooltip.offsetWidth;
      const h = tooltip.offsetHeight;
      let x = e.clientX + pad;
      let y = e.clientY + pad;
      if (x + w > window.innerWidth - 8) x = e.clientX - w - pad;
      if (y + h > window.innerHeight - 8) y = e.clientY - h - pad;
      tooltip.style.left = `${Math.max(8, x)}px`;
      tooltip.style.top = `${Math.max(8, y)}px`;
    });
    el.addEventListener("mouseleave", () => tooltip.removeClass("is-visible"));
  };

  const buildTabs = (host: HTMLElement) => {
    const tabs = host.createDiv({ cls: "ed-tabs" });
    const mk = (id: ViewMode, label: string) => {
      const b = tabs.createEl("button", { cls: "ed-tab", text: label });
      if (mode === id) b.addClass("is-active");
      b.onclick = () => {
        mode = id;
        draw();
      };
    };
    mk("week", t.weekView);
    mk("month", t.monthView);
    mk("year", t.yearView);
    return tabs;
  };

  const buildLegend = (host: HTMLElement) => {
    const legend = host.createDiv({ cls: "ed-legend" });
    legend.createSpan({ text: t.less });
    // Legend follows the same CSS variables as the cells, so a scoped
    // palette (the Overview's blue scale) recolours both together.
    HEAT_COLORS.forEach((_, i) => {
      const box = legend.createDiv({ cls: "ed-legend-box" });
      box.style.background = `var(--ed-heat-${i})`;
    });
    legend.createSpan({ text: t.more });
    return legend;
  };

  const drawYear = () => {
    const today = startOfDay(new Date());
    const start = addDays(today, -364);
    const todayStr = toKey(today);

    const bar = body.createDiv({ cls: "ed-year-bar" });
    bar.createDiv({ cls: "ed-range", text: t.last365days });
    buildTabs(bar);
    buildLegend(bar);

    const scroll = body.createDiv({ cls: "ed-scroll" });
    const monthsRow = scroll.createDiv({ cls: "ed-months" });
    const grid = scroll.createDiv({ cls: "ed-grid-body" });

    const wkLabels = grid.createDiv({ cls: "ed-wk-labels" });
    t.weekdayShort.forEach((w, i) => {
      wkLabels.createDiv({ cls: "ed-wk-label", text: i % 2 === 0 ? w : "" });
    });

    const gridEl = grid.createDiv({ cls: "ed-grid" });
    let cursor = startOfIsoWeek(start);
    let weekIndex = 0;
    let lastMonth = -1;

    while (cursor.getTime() <= today.getTime()) {
      const col = gridEl.createDiv({ cls: "ed-week-col" });
      for (let i = 0; i < 7; i++) {
        const day = addDays(cursor, i);
        const inRange = day.getTime() >= start.getTime() && day.getTime() <= today.getTime();
        const cell = col.createDiv({ cls: "ed-pill" });
        if (!inRange) {
          cell.addClass("is-blank");
          continue;
        }
        const key = toKey(day);
        cell.dataset.level = String(levelOf(key));
        if (key === todayStr) cell.addClass("is-today");
        attachTooltip(cell, key);

        if (day.getDate() <= 7 && day.getMonth() !== lastMonth) {
          lastMonth = day.getMonth();
          const label = monthsRow.createSpan({
            cls: "ed-month-label",
            text: t.monthNames[day.getMonth()],
          });
          label.dataset.week = String(weekIndex);
        }
      }
      cursor = addDays(cursor, 7);
      weekIndex++;
    }
    placeMonthLabels(monthsRow, gridEl);
    // Open on the most recent weeks (right end), not on last year's January.
    // A dashboard rendered in a background tab has no width yet, so also
    // wait for the first real layout (once) before jumping to the end.
    const toEnd = () => (scroll.scrollLeft = scroll.scrollWidth);
    toEnd();
    window.requestAnimationFrame(toEnd);
    const ro = new ResizeObserver(() => {
      if (scroll.clientWidth > 0) {
        toEnd();
        ro.disconnect();
      }
    });
    ro.observe(scroll);
    ctx.onCleanup(() => ro.disconnect());

    renderBadges(body, eachDay(start, today));
  };

  const drawMonth = () => {
    const now = new Date();
    const first = startOfMonth(now);
    const last = endOfMonth(now);
    const todayStr = toKey(now);

    const top = body.createDiv({ cls: "ed-month-top" });
    top.createDiv({
      cls: "ed-month-title",
      text: t.formatMonthTitle(now.getFullYear(), now.getMonth() + 1),
    });
    buildTabs(top);

    const weekdays = body.createDiv({ cls: "ed-cal-weekdays" });
    t.weekdayShort.forEach((w) => weekdays.createDiv({ cls: "ed-cal-wk-label", text: w }));

    const grid = body.createDiv({ cls: "ed-cal-grid" });
    const lead = isoWeekday(first) - 1;
    for (let i = 0; i < lead; i++) grid.createDiv({ cls: "ed-cal-cell is-empty" });

    for (let d = 1; d <= last.getDate(); d++) {
      const day = new Date(now.getFullYear(), now.getMonth(), d);
      const key = toKey(day);
      const cell = grid.createDiv({ cls: "ed-cal-cell", text: String(d) });
      cell.dataset.level = String(levelOf(key));
      if (key === todayStr) cell.addClass("is-today");
      attachTooltip(cell, key);
    }

    const bottom = body.createDiv({ cls: "ed-month-bottom" });
    buildLegend(bottom);
    renderBadges(bottom, eachDay(first, last));
  };

  const drawWeek = () => {
    const now = startOfDay(new Date());
    const start = addDays(now, -6);
    const todayStr = toKey(now);

    const top = body.createDiv({ cls: "ed-week-top" });
    top.createDiv({ cls: "ed-week-range", text: t.formatRange(start, now) });
    buildTabs(top);

    const row = body.createDiv({ cls: "ed-week-row" });
    for (let i = 0; i < 7; i++) {
      const day = addDays(start, i);
      const key = toKey(day);
      const count = Math.round(valueOf(key) * 10) / 10;
      const cardEl = row.createDiv({ cls: "ed-week-card" });
      if (key === todayStr) cardEl.addClass("is-today");
      cardEl.createDiv({
        cls: "ed-week-day",
        text: t.weekdayShort[isoWeekday(day) - 1],
      });
      const dot = cardEl.createDiv({ cls: "ed-week-dot" });
      dot.dataset.level = String(levelOf(key));
      attachTooltip(dot, key);
      cardEl.createDiv({ cls: "ed-week-count", text: String(count) });
      cardEl.createDiv({
        cls: "ed-week-date",
        text: `${day.getMonth() + 1}.${day.getDate()}`,
      });
    }

    renderBadges(body, eachDay(start, now));
  };

  const draw = () => {
    body.empty();
    tooltip.removeClass("is-visible");
    rescale();
    const chips = body.createDiv({ cls: "ed-heat-metrics" });
    for (const [id, label] of METRICS) {
      const b = chips.createEl("button", { cls: "ed-heat-metric", text: label });
      b.toggleClass("is-active", id === metric);
      b.onclick = () => {
        metric = id;
        ctx.settings.heatMetric = id;
        void ctx.save();
        draw();
      };
    }
    if (mode === "year") drawYear();
    else if (mode === "month") drawMonth();
    else drawWeek();
  };

  draw();
}
