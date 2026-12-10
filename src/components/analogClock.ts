import { Ctx, card } from "../ui";
import { isoWeekday } from "../dates";

const SVG = "http://www.w3.org/2000/svg";

/** A plain analog clock for the data-only Overview (no alarms). */
export function renderAnalogClock(parent: HTMLElement, ctx: Ctx) {
  const { t, settings } = ctx;
  const root = card(parent);
  root.addClass("ed-analog");

  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 200 200");
  svg.classList.add("ed-analog-face");
  root.appendChild(svg);
  const el = (tag: string, attrs: Record<string, string | number>, cls?: string) => {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (cls) n.classList.add(cls);
    svg.appendChild(n);
    return n;
  };

  el("circle", { cx: 100, cy: 100, r: 94 }, "ed-analog-rim");
  for (let i = 0; i < 60; i++) {
    const major = i % 5 === 0;
    const a = (i / 60) * Math.PI * 2;
    const r1 = major ? 78 : 84;
    el(
      "line",
      {
        x1: 100 + Math.sin(a) * r1,
        y1: 100 - Math.cos(a) * r1,
        x2: 100 + Math.sin(a) * 88,
        y2: 100 - Math.cos(a) * 88,
      },
      major ? "ed-analog-tick-major" : "ed-analog-tick"
    );
  }
  for (let h = 1; h <= 12; h++) {
    const a = (h / 12) * Math.PI * 2;
    const n = el("text", { x: 100 + Math.sin(a) * 64, y: 100 - Math.cos(a) * 64 + 5 }, "ed-analog-num");
    n.textContent = String(h);
  }
  const hand = (len: number, cls: string) =>
    el("line", { x1: 100, y1: 112, x2: 100, y2: 100 - len }, cls);
  const hourH = hand(46, "ed-analog-hour");
  const minH = hand(68, "ed-analog-min");
  const secH = settings.clockSeconds ? hand(78, "ed-analog-sec") : null;
  el("circle", { cx: 100, cy: 100, r: 4 }, "ed-analog-pin");

  const dateLine = root.createDiv({ cls: "ed-clock-date" });

  const paint = () => {
    const now = new Date();
    const s = now.getSeconds();
    const m = now.getMinutes() + s / 60;
    const h = (now.getHours() % 12) + m / 60;
    hourH.setAttribute("transform", `rotate(${h * 30} 100 100)`);
    minH.setAttribute("transform", `rotate(${m * 6} 100 100)`);
    secH?.setAttribute("transform", `rotate(${s * 6} 100 100)`);
    dateLine.setText(
      `${t.formatDayTitle(now.getMonth() + 1, now.getDate())}　${t.weekdayFull[isoWeekday(now) - 1]}`
    );
  };
  paint();
  const timer = window.setInterval(paint, 1000);
  ctx.onCleanup(() => window.clearInterval(timer));
}
