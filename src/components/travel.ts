import { Notice, setIcon } from "obsidian";
import { Ctx, card, empty, notifyUndo } from "../ui";
import { TravelPlace, TravelTrip, newId } from "../types";
import { daysBetween, startOfDay, toKey } from "../dates";
import { MAP_VIEWBOX, countryName, findCountry, mapCountries } from "../worldmap";

/**
 * Travel: a "light up the map" footprint plus a list of trips with
 * countdowns. Same split as Links / Habits — a compact card on the Overview
 * (next trip + mini map) and a page of its own where everything is edited.
 *
 * Data lives in settings: `travelVisited` (lit country ids) and
 * `travelTrips`. A trip's country shows as "planned" until the trip starts,
 * then it is lit for good (copied into travelVisited, so it can still be
 * switched off by hand like any other country).
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const DATALIST_ID = "ed-travel-countries";

/** The country just lit by a click, so only it plays the glow animation. */
let justLit: string | null = null;
/** The country whose "places visited" panel is open (kept across re-renders). */
let openCountry: string | null = null;

function placesOf(ctx: Ctx, id: string): TravelPlace[] {
  return ctx.settings.travelPlaces[id] ?? [];
}

type Status =
  | { kind: "upcoming"; days: number }
  | { kind: "ongoing"; day: number; total: number }
  | { kind: "past" };

function parse(key: string): Date {
  return new Date(key + "T00:00:00");
}

function statusOf(trip: TravelTrip, today: Date): Status {
  const start = parse(trip.start);
  const end = parse(trip.end || trip.start);
  const toStart = daysBetween(today, start);
  if (toStart > 0) return { kind: "upcoming", days: toStart };
  if (daysBetween(today, end) >= 0) {
    return { kind: "ongoing", day: 1 - toStart, total: daysBetween(start, end) + 1 };
  }
  return { kind: "past" };
}

function statusText(ctx: Ctx, s: Status): string {
  const { t } = ctx;
  if (s.kind === "upcoming") return t.travelIn(s.days);
  if (s.kind === "ongoing") return s.day === 1 && s.total > 1 ? t.travelToday : t.travelOngoing(s.day, s.total);
  return t.travelPast;
}

function sortedTrips(trips: TravelTrip[]): TravelTrip[] {
  return [...trips].sort((a, b) => a.start.localeCompare(b.start));
}

/** Trips that have started light their country permanently. */
async function absorbStartedTrips(ctx: Ctx, today: Date) {
  const { settings } = ctx;
  let changed = false;
  for (const trip of settings.travelTrips) {
    if (!trip.country || settings.travelVisited.includes(trip.country)) continue;
    if (statusOf(trip, today).kind !== "upcoming") {
      settings.travelVisited.push(trip.country);
      changed = true;
    }
  }
  if (changed) await ctx.save();
}

function plannedSet(ctx: Ctx, today: Date): Set<string> {
  const lit = new Set(ctx.settings.travelVisited);
  const planned = new Set<string>();
  for (const trip of ctx.settings.travelTrips) {
    if (trip.country && !lit.has(trip.country) && statusOf(trip, today).kind === "upcoming") {
      planned.add(trip.country);
    }
  }
  return planned;
}

function drawMap(
  parent: HTMLElement,
  ctx: Ctx,
  today: Date,
  onCountry: ((id: string) => void) | null
): SVGSVGElement {
  const lit = new Set(ctx.settings.travelVisited);
  const planned = plannedSet(ctx, today);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", MAP_VIEWBOX);
  svg.setAttribute("class", "ed-travel-map");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  // Shapes first, dots after, so a small island state sits on top.
  const all = mapCountries(ctx.settings.lang);
  const ordered = [...all.filter((c) => !c.dot), ...all.filter((c) => c.dot)];
  for (const c of ordered) {
    let path: SVGElement;
    if (c.dot) {
      path = document.createElementNS(SVG_NS, "circle");
      path.setAttribute("cx", c.dot.x.toFixed(1));
      path.setAttribute("cy", c.dot.y.toFixed(1));
      path.setAttribute("r", "1.6");
    } else {
      path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", c.d);
    }
    const cls = ["ed-travel-country"];
    if (c.dot) cls.push("is-dot");
    if (lit.has(c.id)) cls.push("is-lit");
    else if (planned.has(c.id)) cls.push("is-planned");
    if (c.id === justLit && lit.has(c.id)) cls.push("is-just-lit");
    path.setAttribute("class", cls.join(" "));
    const title = document.createElementNS(SVG_NS, "title");
    const places = placesOf(ctx, c.id).map((p) => p.name);
    title.textContent = places.length ? `${c.name} · ${places.join("、")}` : c.name;
    path.appendChild(title);
    if (onCountry) path.addEventListener("click", () => onCountry(c.id));
    svg.appendChild(path);
  }
  justLit = null;
  parent.appendChild(svg);
  return svg;
}

async function toggleCountry(ctx: Ctx, id: string) {
  const v = ctx.settings.travelVisited;
  const i = v.indexOf(id);
  if (i >= 0) v.splice(i, 1);
  else {
    v.push(id);
    justLit = id;
  }
  await ctx.save();
  ctx.refresh();
}

function ensureDatalist(ctx: Ctx) {
  document.getElementById(DATALIST_ID)?.remove();
  const list = document.body.createEl("datalist");
  list.id = DATALIST_ID;
  for (const c of mapCountries(ctx.settings.lang)) list.createEl("option", { value: c.name });
  ctx.onCleanup(() => list.remove());
}

// -------------------------------------------------------------------- Zoom

interface View { x: number; y: number; w: number; h: number }

/** Zoom/pan of the big map, kept across re-renders (lighting a country
 *  re-renders the page, which should not throw you back to the world view). */
let bigView: View | null = null;

const MAX_ZOOM = 12;
const DOT_RADIUS = 1.6;

/**
 * Wheel / pinch to zoom around the pointer, drag to pan, plus + / − / reset
 * buttons. Works by moving the SVG viewBox, so shapes stay sharp. A drag
 * swallows the click that ends it, so panning never toggles a country.
 */
function enableZoom(box: HTMLElement, svg: SVGSVGElement) {
  const [bx, by, bw, bh] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  const base: View = { x: bx, y: by, w: bw, h: bh };
  let view: View = bigView && bigView.w <= base.w ? { ...bigView } : { ...base };
  const dots = Array.from(svg.querySelectorAll("circle"));

  const clamp = (v: View): View => {
    const w = Math.min(base.w, Math.max(base.w / MAX_ZOOM, v.w));
    const h = (w / base.w) * base.h;
    const x = Math.min(base.x + base.w - w, Math.max(base.x, v.x));
    const y = Math.min(base.y + base.h - h, Math.max(base.y, v.y));
    return { x, y, w, h };
  };
  const apply = () => {
    view = clamp(view);
    bigView = view;
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    // Dots keep a steady on-screen size instead of ballooning when zoomed.
    const r = DOT_RADIUS * Math.max(0.12, view.w / base.w);
    for (const d of dots) d.setAttribute("r", r.toFixed(2));
    box.toggleClass("is-zoomed", view.w < base.w - 0.01);
  };
  /** Zoom by `factor` (<1 = in) keeping screen point (px, py) fixed. */
  const zoomAt = (factor: number, px: number, py: number) => {
    const rect = svg.getBoundingClientRect();
    const fx = (px - rect.left) / rect.width;
    const fy = (py - rect.top) / rect.height;
    const ux = view.x + fx * view.w;
    const uy = view.y + fy * view.h;
    const w = view.w * factor;
    const h = view.h * factor;
    view = { x: ux - fx * w, y: uy - fy * h, w, h };
    apply();
  };
  const zoomCentre = (factor: number) => {
    const rect = svg.getBoundingClientRect();
    zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };

  svg.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      // Trackpad pinch arrives as ctrl+wheel with small deltas.
      const k = e.ctrlKey ? 0.01 : 0.0015;
      zoomAt(Math.exp(e.deltaY * k), e.clientX, e.clientY);
    },
    { passive: false }
  );

  let drag: { id: number; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null =
    null;
  let suppressClick = false;
  svg.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
  });
  svg.addEventListener("pointermove", (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      svg.setPointerCapture(e.pointerId);
      box.addClass("is-dragging");
    }
    const rect = svg.getBoundingClientRect();
    view = { ...view, x: drag.vx - (dx / rect.width) * view.w, y: drag.vy - (dy / rect.height) * view.h };
    apply();
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    suppressClick = drag.moved;
    drag = null;
    box.removeClass("is-dragging");
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  svg.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    },
    true
  );

  const tools = box.createDiv({ cls: "ed-travel-zoom" });
  const btn = (icon: string, label: string, fn: () => void) => {
    const b = tools.createEl("button", { cls: "ed-icon-btn" });
    setIcon(b, icon);
    b.setAttr("aria-label", label);
    b.onclick = fn;
  };
  btn("plus", "+", () => zoomCentre(0.6));
  btn("minus", "−", () => zoomCentre(1 / 0.6));
  btn("maximize", "1:1", () => {
    view = { ...base };
    apply();
  });

  apply();
}

// ------------------------------------------------------------------ Places

/** "Where I went" inside one country: a list plus an add row. */
function renderPlaces(panel: HTMLElement, ctx: Ctx, id: string) {
  const { t, settings } = ctx;
  const head = panel.createDiv({ cls: "ed-travel-places-head" });
  head.createSpan({ cls: "ed-travel-places-title", text: t.travelPlacesTitle(countryName(settings.lang, id)) });
  const close = head.createEl("button", { cls: "ed-icon-btn" });
  setIcon(close, "x");
  close.onclick = () => {
    openCountry = null;
    ctx.refresh();
  };

  const places = placesOf(ctx, id);
  if (places.length === 0) panel.createDiv({ cls: "ed-empty", text: t.travelPlacesEmpty });
  const list = panel.createDiv({ cls: "ed-travel-places-list" });
  // Dated places oldest first, undated ones after in the order added.
  const shown = [...places].sort((a, b) =>
    a.date && b.date ? a.date.localeCompare(b.date) : a.date ? -1 : b.date ? 1 : 0
  );
  for (const p of shown) {
    const row = list.createDiv({ cls: "ed-travel-place" });
    row.createSpan({ cls: "ed-travel-place-pin", text: "📍" });
    row.createSpan({ cls: "ed-travel-place-name", text: p.name });
    if (p.date) row.createSpan({ cls: "ed-travel-place-date", text: p.date });
    const del = row.createEl("button", { cls: "ed-icon-btn ed-travel-place-del" });
    setIcon(del, "x");
    del.setAttr("aria-label", t.travelDelete);
    del.onclick = async () => {
      const arr = settings.travelPlaces[id] ?? [];
      const i = arr.findIndex((x) => x.id === p.id);
      if (i < 0) return;
      arr.splice(i, 1);
      if (arr.length === 0) delete settings.travelPlaces[id];
      await ctx.save();
      ctx.refresh();
      notifyUndo(t.travelPlaceDeleted, t.undo, async () => {
        (settings.travelPlaces[id] ??= []).push(p);
        await ctx.save();
        ctx.refresh();
      });
    };
  }

  const add = panel.createDiv({ cls: "ed-add-row ed-travel-places-add" });
  const name = add.createEl("input", { cls: "ed-add-input", type: "text" });
  name.placeholder = t.travelPlaceName;
  const date = add.createEl("input", { cls: "ed-add-input", type: "month" });
  date.setAttr("aria-label", t.travelPlaceDate);
  const submit = async () => {
    // Several at once: "北京、上海, 西安" adds three places.
    const names = name.value.split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean);
    if (names.length === 0) return;
    const arr = (settings.travelPlaces[id] ??= []);
    for (const n of names) arr.push({ id: newId(), name: n, date: date.value || "" });
    await ctx.save();
    ctx.refresh();
  };
  name.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  });
  const btn = add.createEl("button", { cls: "ed-btn ed-btn-compact", text: t.addDeadline });
  btn.onclick = () => void submit();
  // Keep typing after a re-render: the panel is rebuilt, so refocus it.
  window.setTimeout(() => {
    if (document.activeElement === document.body) name.focus();
  }, 0);
}

// ---------------------------------------------------------------- Progress

/** Lit share by count and by land area, as two labelled bars. */
function litProgress(ctx: Ctx) {
  const all = mapCountries(ctx.settings.lang);
  const lit = new Set(ctx.settings.travelVisited);
  let litArea = 0;
  let totalArea = 0;
  let n = 0;
  for (const c of all) {
    totalArea += c.area;
    if (lit.has(c.id)) {
      litArea += c.area;
      n++;
    }
  }
  return { n, total: all.length, litArea, totalArea };
}

const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
const fmtPct = (p: number) => (p > 0 && p < 0.1 ? "<0.1" : p.toFixed(1)) + "%";

function renderProgress(parent: HTMLElement, ctx: Ctx, compact = false) {
  const { t } = ctx;
  const p = litProgress(ctx);
  const wrap = parent.createDiv({ cls: "ed-travel-progress" + (compact ? " is-compact" : "") });
  const row = (label: string, value: string, share: number) => {
    const r = wrap.createDiv({ cls: "ed-travel-prog-row" });
    const head = r.createDiv({ cls: "ed-travel-prog-head" });
    head.createSpan({ cls: "ed-travel-prog-label", text: label });
    head.createSpan({ cls: "ed-travel-prog-value", text: value });
    head.createSpan({ cls: "ed-travel-prog-pct", text: fmtPct(share) });
    const bar = r.createDiv({ cls: "ed-travel-bar" });
    // A non-zero share always shows a sliver, even when it rounds to 0%.
    const w = share > 0 ? Math.max(1, Math.min(100, share)) : 0;
    bar.createDiv({ cls: "ed-travel-bar-fill" }).style.width = `${w}%`;
  };
  row(t.travelByCount, `${p.n} / ${p.total}`, pct(p.n, p.total));
  row(
    t.travelByArea,
    t.travelAreaValue(Math.round(p.litArea / 10000) / 100, Math.round(p.totalArea / 10000) / 100),
    pct(p.litArea, p.totalArea)
  );
}

// ---------------------------------------------------------------- Overview

export function renderTravel(parent: HTMLElement, ctx: Ctx) {
  const { t, settings } = ctx;
  const today = startOfDay(new Date());
  void absorbStartedTrips(ctx, today);

  const root = card(parent, `✈️ ${t.travel}`);
  root.addClass("ed-travel");
  const body = root.createDiv({ cls: "ed-travel-summary" });

  const side = body.createDiv({ cls: "ed-travel-next" });
  const current = sortedTrips(settings.travelTrips).filter(
    (trip) => statusOf(trip, today).kind !== "past"
  );
  if (settings.travelTrips.length === 0) {
    empty(side, t.travelEmpty);
  } else if (current.length === 0) {
    empty(side, t.travelNoUpcoming);
  } else {
    for (const trip of current.slice(0, 3)) {
      const row = side.createDiv({ cls: "ed-travel-next-row" });
      const s = statusOf(trip, today);
      row.toggleClass("is-ongoing", s.kind === "ongoing");
      row.createDiv({ cls: "ed-travel-next-dest", text: trip.destination });
      row.createDiv({ cls: "ed-travel-next-when", text: statusText(ctx, s) });
    }
  }
  renderProgress(side, ctx, true);

  const mapBox = body.createDiv({ cls: "ed-travel-mini" });
  drawMap(mapBox, ctx, today, null);
  mapBox.setAttr("role", "button");
  mapBox.onclick = () => ctx.navigate?.("travel");
}

// -------------------------------------------------------------------- Page

export function renderTravelPage(parent: HTMLElement, ctx: Ctx) {
  const { t, settings } = ctx;
  const lang = settings.lang;
  const today = startOfDay(new Date());
  void absorbStartedTrips(ctx, today);
  ensureDatalist(ctx);

  // ---- map
  const total = mapCountries(lang).length;
  const mapCard = card(parent, `🗺️ ${t.travelMap}`);
  mapCard.addClass("ed-travel-page-map");
  renderProgress(mapCard, ctx);

  const bigBox = mapCard.createDiv({ cls: "ed-travel-big" });
  const bigSvg = drawMap(bigBox, ctx, today, (id) => void toggleCountry(ctx, id));
  enableZoom(bigBox, bigSvg);

  const legend = mapCard.createDiv({ cls: "ed-travel-legend" });
  legend.createSpan({ cls: "ed-travel-swatch is-lit" });
  legend.createSpan({ text: t.travelVisited });
  legend.createSpan({ cls: "ed-travel-swatch is-planned" });
  legend.createSpan({ text: t.travelPlanned });
  mapCard.createDiv({ cls: "ed-travel-hint", text: t.travelMapHint });

  // Lit countries as a list, A–Z by English name in both languages, grouped
  // under their first letter; plus a name box for ones too small to click.
  const visited = [...settings.travelVisited]
    .map((id) => ({ id, name: countryName(lang, id), en: countryName("en", id) }))
    .sort((a, b) => a.en.localeCompare(b.en, "en", { sensitivity: "base" }));
  const list = mapCard.createDiv({ cls: "ed-travel-list" });
  if (visited.length === 0) list.createDiv({ cls: "ed-empty", text: t.travelNoVisited });
  let group: HTMLElement | null = null;
  let letter = "";
  let openGroup: HTMLElement | null = null;
  if (openCountry && !settings.travelVisited.includes(openCountry)) openCountry = null;
  for (const v of visited) {
    // Strip accents so "Åland" files under A, not after Z.
    const first = v.en.normalize("NFD").charAt(0).toUpperCase();
    if (first !== letter || !group) {
      letter = first;
      const g = list.createDiv({ cls: "ed-travel-group" });
      g.createDiv({ cls: "ed-travel-letter", text: letter });
      group = g.createDiv({ cls: "ed-travel-group-items" });
    }
    const row = group.createDiv({ cls: "ed-travel-chip is-openable" });
    if (v.id === openCountry) {
      row.addClass("is-open");
      openGroup = group.parentElement;
    }
    row.setAttr("role", "button");
    row.setAttr("title", t.travelPlacesOpen);
    row.onclick = () => {
      openCountry = openCountry === v.id ? null : v.id;
      ctx.refresh();
    };
    row.createSpan({ cls: "ed-travel-chip-name", text: v.name });
    if (lang === "cn" && v.en !== v.name) row.createSpan({ cls: "ed-travel-chip-en", text: v.en });
    const count = placesOf(ctx, v.id).length;
    if (count > 0) row.createSpan({ cls: "ed-travel-chip-count", text: String(count) });
    const x = row.createEl("button", { cls: "ed-travel-chip-x" });
    setIcon(x, "x");
    x.setAttr("aria-label", t.travelDelete);
    x.onclick = (e) => {
      e.stopPropagation();
      void toggleCountry(ctx, v.id);
    };
  }
  if (openCountry && openGroup) {
    const panel = createDiv({ cls: "ed-travel-places" });
    openGroup.after(panel);
    renderPlaces(panel, ctx, openCountry);
  }
  const chips = mapCard.createDiv({ cls: "ed-travel-chips" });
  const litInput = chips.createEl("input", { cls: "ed-add-input ed-travel-lit-input", type: "text" });
  litInput.placeholder = t.travelLitAdd;
  litInput.setAttr("list", DATALIST_ID);
  litInput.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const c = findCountry(lang, litInput.value);
    if (!c) {
      new Notice(t.travelCountryUnknown);
      return;
    }
    if (!settings.travelVisited.includes(c.id)) void toggleCountry(ctx, c.id);
  });

  // ---- trips
  const tripsCard = card(parent, `🧳 ${t.travelTrips}`);
  tripsCard.addClass("ed-travel-trips");
  const trips = sortedTrips(settings.travelTrips);
  const upcoming = trips.filter((tr) => statusOf(tr, today).kind !== "past");
  const past = trips.filter((tr) => statusOf(tr, today).kind === "past").reverse();
  if (trips.length === 0) empty(tripsCard, t.travelEmpty);

  for (const trip of [...upcoming, ...past]) {
    const s = statusOf(trip, today);
    const row = tripsCard.createDiv({ cls: `ed-travel-trip is-${s.kind}` });
    const main = row.createDiv({ cls: "ed-travel-trip-main" });
    main.createDiv({ cls: "ed-travel-trip-dest", text: trip.destination });
    const meta = [trip.end && trip.end !== trip.start ? `${trip.start} → ${trip.end}` : trip.start];
    if (trip.country) meta.push(countryName(lang, trip.country));
    main.createDiv({ cls: "ed-travel-trip-meta", text: meta.join(" · ") });
    row.createDiv({ cls: "ed-travel-trip-badge", text: statusText(ctx, s) });

    const del = row.createEl("button", { cls: "ed-icon-btn ed-travel-trip-del" });
    setIcon(del, "trash-2");
    del.setAttr("aria-label", t.travelDelete);
    del.onclick = async () => {
      const i = settings.travelTrips.findIndex((x) => x.id === trip.id);
      if (i < 0) return;
      settings.travelTrips.splice(i, 1);
      await ctx.save();
      ctx.refresh();
      notifyUndo(t.travelDeleted, t.undo, async () => {
        settings.travelTrips.push(trip);
        await ctx.save();
        ctx.refresh();
      });
    };
  }

  // ---- add
  const add = tripsCard.createDiv({ cls: "ed-add-row ed-travel-add" });
  const dest = add.createEl("input", { cls: "ed-add-input", type: "text" });
  dest.placeholder = t.travelAddDest;
  const country = add.createEl("input", { cls: "ed-add-input", type: "text" });
  country.placeholder = t.travelAddCountry;
  country.setAttr("list", DATALIST_ID);
  const start = add.createEl("input", { cls: "ed-add-input", type: "date" });
  start.value = toKey(today);
  const end = add.createEl("input", { cls: "ed-add-input", type: "date" });
  start.addEventListener("change", () => {
    if (!end.value || end.value < start.value) end.value = start.value;
  });

  const submit = async () => {
    const destination = dest.value.trim();
    if (!destination || !start.value) return;
    let countryId = "";
    if (country.value.trim()) {
      const c = findCountry(lang, country.value);
      if (!c) {
        new Notice(t.travelCountryUnknown);
        return;
      }
      countryId = c.id;
    }
    const endKey = end.value && end.value >= start.value ? end.value : start.value;
    settings.travelTrips.push({
      id: newId(),
      destination,
      country: countryId,
      start: start.value,
      end: endKey,
    });
    await ctx.save();
    ctx.refresh();
  };
  dest.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  });
  const btn = add.createEl("button", { cls: "ed-btn ed-btn-compact", text: t.addDeadline });
  btn.onclick = () => void submit();
}
