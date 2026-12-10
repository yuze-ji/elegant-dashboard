import { Ctx, HoverTooltip, badge, card, empty } from "../ui";
import { themeColors } from "../charts";
import { FocusEngine } from "../focus";
import { addDays, isoWeekday, startOfDay, toKey } from "../dates";

type Range = 7 | 30 | 365;

export function renderFocusHistory(
  parent: HTMLElement,
  ctx: Ctx,
  engine: FocusEngine,
  opts: { chartOnly?: boolean } = {}
) {
  const { t } = ctx;
  const root = card(parent, `⏱️ ${t.focusHistory}`);
  root.createDiv({ cls: "ed-divider" });
  const body = root.createDiv();

  let range: Range = 30;
  const tooltip = new HoverTooltip(ctx.onCleanup);
  const colors = themeColors();

  // One observer for the component, re-pointed on each draw, so repeated
  // redraws cannot pile up observers on detached nodes.
  let ro: ResizeObserver | null = null;
  ctx.onCleanup(() => ro?.disconnect());

  const draw = () => {
    body.empty();
    ro?.disconnect();

    const log = ctx.settings.focusLog;
    if (Object.keys(log).length === 0) {
      empty(body, t.noFocusData);
      return;
    }

    const today = startOfDay(new Date());
    const start = addDays(today, -(range - 1));
    const dates: string[] = [];
    for (let d = start; d.getTime() <= today.getTime(); d = addDays(d, 1)) {
      dates.push(toKey(d));
    }
    const values = dates.map((d) => log[d] || 0);

    // ---- range tabs
    const bar = body.createDiv({ cls: "ed-year-bar" });
    bar.createDiv({
      cls: "ed-range",
      text: t.last365days.replace(/365/, String(range)),
    });
    const tabs = bar.createDiv({ cls: "ed-tabs" });
    const mkTab = (r: Range, label: string) => {
      const b = tabs.createEl("button", { cls: "ed-tab", text: label });
      if (range === r) b.addClass("is-active");
      b.onclick = () => {
        range = r;
        draw();
      };
    };
    mkTab(7, t.weekView);
    mkTab(30, t.monthView);
    mkTab(365, t.yearView);

    // ---- chart: stacked bars, one colour per task/project/habit, so the
    // chart shows *what* the time went to, not only how much. The year view
    // buckets by week — 365 hairline bars would be unreadable.
    const chartWrap = body.createDiv({ cls: "ed-focus-chart" });
    const canvas = chartWrap.createEl("canvas", { cls: "ed-chart-canvas" });
    const legend = body.createDiv({ cls: "ed-focus-legend" });

    const PALETTE = ["#6B8BD6", "#E9A46A", "#7FB89A", "#C792D8", "#E58C8C", "#B9B4A7"];
    const inRangeSet = new Set(dates);
    const targetRows = Object.values(ctx.settings.focusTargets)
      .map((e) => ({
        e,
        total: Object.entries(e.log).filter(([d]) => inRangeSet.has(d)).reduce((a, [, v]) => a + v, 0),
      }))
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total);
    const top = targetRows.slice(0, 5);
    const rest = targetRows.slice(5);
    const cn = ctx.settings.lang === "cn";
    type Series = { name: string; color: string; at: (d: string) => number };
    const series: Series[] = top.map((r, i) => ({ name: r.e.name, color: PALETTE[i], at: (d) => r.e.log[d] || 0 }));
    if (rest.length)
      series.push({
        name: cn ? "其他" : "Other",
        color: PALETTE[5],
        at: (d) => rest.reduce((a, r) => a + (r.e.log[d] || 0), 0),
      });
    const named = [...series]; // snapshot, so "unattributed" never sums itself
    const attributedAt = (d: string) => named.reduce((a, s) => a + s.at(d), 0);
    series.push({
      name: t.focusUnattributed,
      color: "rgba(140,140,140,0.35)",
      at: (d) => Math.max(0, (log[d] || 0) - attributedAt(d)),
    });

    // buckets: days (7 / 30) or ISO weeks (365)
    const buckets: Array<{ label: string; days: string[] }> = [];
    if (range === 365) {
      for (let i = 0; i < dates.length; ) {
        const d0 = new Date(dates[i] + "T00:00:00");
        const wk: string[] = [];
        do {
          wk.push(dates[i]);
          i++;
        } while (i < dates.length && isoWeekday(new Date(dates[i] + "T00:00:00")) !== 1);
        buckets.push({ label: `${d0.getMonth() + 1}/${d0.getDate()}`, days: wk });
      }
    } else {
      for (const d of dates) {
        const dt = new Date(d + "T00:00:00");
        buckets.push({ label: `${dt.getMonth() + 1}/${dt.getDate()}`, days: [d] });
      }
    }
    const stacks = buckets.map((b) => series.map((s) => b.days.reduce((a, d) => a + s.at(d), 0)));
    const totals = stacks.map((st) => st.reduce((a, v) => a + v, 0));

    let hover = -1;
    let slots: Array<{ left: number; right: number }> = [];
    const paint = () => {
      const w = Math.max(280, chartWrap.clientWidth || 520);
      const h = 190;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const g = canvas.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const padL = 34, padB = 20, padT = 8, padR = 6;
      const pw = w - padL - padR, ph = h - padT - padB;
      const maxV = Math.max(10, ...totals);
      const step = Math.pow(10, Math.floor(Math.log10(maxV)));
      const nice = Math.ceil(maxV / step) * step;
      g.font = "9px var(--font-monospace, monospace)";
      g.fillStyle = colors.muted;
      g.textAlign = "right";
      g.textBaseline = "middle";
      for (let i = 0; i <= 3; i++) {
        const v = (nice / 3) * i;
        const y = padT + ph - (v / nice) * ph;
        g.strokeStyle = colors.border;
        g.globalAlpha = 0.6;
        g.beginPath();
        g.moveTo(padL, Math.round(y) + 0.5);
        g.lineTo(padL + pw, Math.round(y) + 0.5);
        g.stroke();
        g.globalAlpha = 1;
        g.fillText(String(Math.round(v)), padL - 6, y);
      }
      const n = buckets.length;
      const slot = pw / n;
      const bw = Math.max(2, Math.min(22, slot * 0.62));
      slots = [];
      stacks.forEach((st, i) => {
        const cx = padL + slot * i + slot / 2;
        slots.push({ left: padL + slot * i, right: padL + slot * (i + 1) });
        if (i === hover) {
          g.fillStyle = colors.border;
          g.globalAlpha = 0.35;
          g.fillRect(padL + slot * i, padT, slot, ph);
          g.globalAlpha = 1;
        }
        let y = padT + ph;
        const segs = st.map((v, k) => ({ v, k })).filter((x) => x.v > 0);
        segs.forEach(({ v, k }, j) => {
          const hh = (v / nice) * ph;
          y -= hh;
          g.fillStyle = series[k].color;
          const r = j === segs.length - 1 ? Math.min(3, bw / 2, hh) : 0;
          g.beginPath();
          g.moveTo(cx - bw / 2, y + hh);
          g.lineTo(cx - bw / 2, y + r);
          g.quadraticCurveTo(cx - bw / 2, y, cx - bw / 2 + r, y);
          g.lineTo(cx + bw / 2 - r, y);
          g.quadraticCurveTo(cx + bw / 2, y, cx + bw / 2, y + r);
          g.lineTo(cx + bw / 2, y + hh);
          g.closePath();
          g.fill();
        });
      });
      g.fillStyle = colors.muted;
      g.textAlign = "center";
      g.textBaseline = "top";
      const every = Math.max(1, Math.ceil(36 / slot));
      buckets.forEach((b, i) => {
        if (i % every !== 0 && i !== n - 1) return;
        g.fillText(b.label, padL + slot * i + slot / 2, padT + ph + 6);
      });
    };
    paint();

    for (const sr of series) {
      const item = legend.createDiv({ cls: "ed-focus-legend-item" });
      item.createSpan({ cls: "ed-focus-legend-dot" }).style.background = sr.color;
      item.createSpan({ text: sr.name });
    }

    canvas.addEventListener("mousemove", (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const idx = slots.findIndex((sl) => x >= sl.left && x < sl.right);
      if (idx !== hover) {
        hover = idx;
        paint();
      }
      if (idx === -1 || totals[idx] === 0) {
        tooltip.hide();
        return;
      }
      tooltip.el.empty();
      const b = buckets[idx];
      const head =
        b.days.length > 1
          ? `${b.days[0]} → ${b.days[b.days.length - 1]}`
          : (() => {
              const dt = new Date(b.days[0] + "T00:00:00");
              return `${t.formatDayTitle(dt.getMonth() + 1, dt.getDate())} ${t.weekdayFull[isoWeekday(dt) - 1]}`;
            })();
      tooltip.el.createDiv({ cls: "ed-tooltip-date", text: head });
      tooltip.el.createDiv({ cls: "ed-tooltip-count", text: `${totals[idx]} ${t.minuteUnit}` });
      stacks[idx].forEach((v, k) => {
        if (v <= 0) return;
        const row = tooltip.el.createDiv({ cls: "ed-focus-tip-row" });
        row.createSpan({ cls: "ed-focus-legend-dot" }).style.background = series[k].color;
        row.createSpan({ text: `${series[k].name} · ${v} ${t.minuteUnit}` });
      });
      tooltip.show();
      tooltip.move(e);
    });
    canvas.addEventListener("mouseleave", () => {
      if (hover !== -1) {
        hover = -1;
        paint();
      }
      tooltip.hide();
    });

    ro = new ResizeObserver(() => {
      if (chartWrap.clientWidth > 0) paint();
    });
    ro.observe(chartWrap);

    // Overview: the chart and its legend say it all; Pulse already carries
    // the totals, and the Focus page keeps the full breakdown.
    if (opts.chartOnly) return;

    // ---- summary badges
    const total = values.reduce((s, v) => s + v, 0);
    const activeDays = values.filter((v) => v > 0).length;
    const best = Math.max(0, ...values);
    const bestIdx = values.indexOf(best);

    const row = body.createDiv({ cls: "ed-badges" });
    badge(row, `${t.totalFocus} ${formatMinutes(total, t.hoursUnit, t.minuteUnit)}`);
    badge(
      row,
      `${t.avgPerDay} ${activeDays > 0 ? Math.round(total / activeDays) : 0} ${t.minuteUnit}`
    );
    badge(row, `${t.activeDaysShort} ${activeDays} ${t.daysUnit}`);
    if (best > 0) {
      const d = new Date(dates[bestIdx] + "T00:00:00");
      badge(row, `${t.bestDay} ${best} ${t.minuteUnit} (${d.getMonth() + 1}/${d.getDate()})`);
    }
    badge(row, `${t.streak} ${currentStreak(log)} ${t.daysUnit}`);

    // ---- where it went: per task / project, within the same range
    const inRange = new Set(dates);
    const rows = Object.values(ctx.settings.focusTargets)
      .map((entry) => ({
        entry,
        minutes: Object.entries(entry.log)
          .filter(([d]) => inRange.has(d))
          .reduce((s, [, v]) => s + v, 0),
      }))
      .filter((r) => r.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes);
    const attributed = rows.reduce((s, r) => s + r.minutes, 0);
    if (rows.length > 0) {
      const wrap = body.createDiv({ cls: "ed-focus-breakdown" });
      wrap.createDiv({ cls: "ed-focus-breakdown-title", text: t.focusBreakdown });
      const max = rows[0].minutes;
      for (const { entry, minutes } of rows.slice(0, 12)) {
        const exists =
          entry.kind === "task"
            ? ctx.settings.storedTasks.some((x) => x.id === entry.id)
            : entry.kind === "habit"
              ? ctx.settings.habits.some((h) => h.id === entry.id)
              : ctx.settings.storedProjects.some((p) => p.id === entry.id);
        const line = wrap.createDiv({ cls: "ed-focus-breakdown-row" });
        line.createSpan({
          cls: "ed-focus-breakdown-kind",
          text: entry.kind === "task" ? "✅" : entry.kind === "habit" ? "🔁" : "🎯",
        });
        const name = line.createSpan({
          cls: "ed-focus-breakdown-name",
          text: exists ? entry.name : `${entry.name} ${t.focusTargetGone}`,
        });
        name.setAttr("title", name.getText());
        const bar = line.createDiv({ cls: "ed-focus-breakdown-bar" });
        bar.createDiv({ cls: "ed-focus-breakdown-fill" }).style.width =
          `${Math.max(3, Math.round((minutes / max) * 100))}%`;
        line.createSpan({
          cls: "ed-focus-breakdown-min",
          text: formatMinutes(minutes, t.hoursUnit, t.minuteUnit),
        });
      }
      if (total > attributed) {
        const line = wrap.createDiv({ cls: "ed-focus-breakdown-row is-rest" });
        line.createSpan({ cls: "ed-focus-breakdown-kind", text: "·" });
        line.createSpan({ cls: "ed-focus-breakdown-name", text: t.focusUnattributed });
        line.createDiv({ cls: "ed-focus-breakdown-bar" });
        line.createSpan({
          cls: "ed-focus-breakdown-min",
          text: formatMinutes(total - attributed, t.hoursUnit, t.minuteUnit),
        });
      }
    }
  };

  draw();

  // Redraw whenever a minute is banked. The engine emits every second, so
  // compare the logged total and skip the ticks that changed nothing.
  let lastTotal = totalMinutes(ctx.settings.focusLog);
  const unsubscribe = engine.onChange(() => {
    const now = totalMinutes(ctx.settings.focusLog);
    if (now === lastTotal) return;
    lastTotal = now;
    draw();
  });
  ctx.onCleanup(unsubscribe);
}

function totalMinutes(log: Record<string, number>): number {
  return Object.values(log).reduce((s, v) => s + v, 0);
}

function formatMinutes(mins: number, hoursUnit: string, minuteUnit: string): string {
  if (mins < 60) return `${mins} ${minuteUnit}`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} ${hoursUnit}` : `${h} ${hoursUnit} ${m} ${minuteUnit}`;
}

/**
 * Consecutive days with focus time, counting back from today. Today not being
 * logged yet does not break the streak — only a gap before it does.
 */
function currentStreak(log: Record<string, number>): number {
  let day = startOfDay(new Date());
  if (!(log[toKey(day)] > 0)) day = addDays(day, -1);
  let streak = 0;
  while (log[toKey(day)] > 0) {
    streak++;
    day = addDays(day, -1);
  }
  return streak;
}
