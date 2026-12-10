import { ItemView, WorkspaceLeaf, setIcon } from "obsidian";
import type DashboardPlugin from "./main";
import { Ctx } from "./ui";
import {
  BENTO_LAYOUT,
  COMPACT_MODULES,
  MODULE_ORDER,
  ModuleId,
  SIDEBAR_MODULES,
} from "./types";
import { BUNDLED_BACKGROUND, GRADIENT_BACKGROUND } from "./settings";
import { renderActivity } from "./components/activity";
import { renderClock } from "./components/clock";
import { renderDeadlineCalendar, renderDeadlines } from "./components/deadlines";
import { renderHabits, renderHabitsPage } from "./components/habits";
import { renderLanguage, renderLanguagePage } from "./components/language";
import { renderTodayOverview } from "./components/today";
import { renderAgenda } from "./components/agenda";
import { renderHomeHeader } from "./components/home";
import { renderLinks, renderLinksPage } from "./components/links";
import { renderTravel, renderTravelPage } from "./components/travel";
import { renderCustomPanels } from "./components/custom";
import { renderFocusTimer } from "./components/focusTimer";
import { renderProjects } from "./components/projects";
import { renderGantt } from "./components/gantt";
import { renderTaskboard } from "./components/taskboard";
import { renderTaskDetails } from "./components/taskDetails";
import { renderRecent } from "./components/recent";
import { renderCourses } from "./components/courses";
import { renderStats } from "./components/stats";
import { renderTrends } from "./components/trends";
import { renderFocusHistory } from "./components/focusHistory";
import { renderPulse } from "./components/pulse";
import { renderAnalogClock } from "./components/analogClock";

/** Flips Obsidian between its light and dark base theme. */
export function toggleTheme(app: unknown) {
  (app as { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(
    "theme:toggle-light-dark"
  );
}

const NAV_ICONS: Record<string, string> = {
  dashboard: "layout-dashboard",
  projects: "folder-kanban",
  tasks: "check-square",
  deadlines: "hourglass",
  habits: "flame",
  language: "languages",
  focus: "timer",
  links: "link",
  travel: "plane",
};

export const VIEW_TYPE_DASHBOARD = "elegant-dashboard-view";

type Page =
  | "dashboard"
  | "projects"
  | "tasks"
  | "deadlines"
  | "habits"
  | "language"
  | "focus"
  | "links"
  | "travel";

export class DashboardView extends ItemView {
  private cleanups: Array<() => void> = [];
  private renderToken = 0;
  private pendingRefresh: number | null = null;
  /** Projects and Tasks are rendered in-plugin rather than opening the notes. */
  private page: Page = "dashboard";

  constructor(leaf: WorkspaceLeaf, private plugin: DashboardPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_DASHBOARD;
  }

  getDisplayText(): string {
    return this.plugin.strings().dashboard;
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen() {
    this.registerEvent(this.app.vault.on("modify", () => this.scheduleRefresh()));
    this.registerEvent(this.app.vault.on("create", () => this.scheduleRefresh()));
    this.registerEvent(this.app.vault.on("delete", () => this.scheduleRefresh()));
    // Moving a note between course folders, and checklist counts (read from
    // the metadata cache, which can land after `modify`) both change Courses.
    this.registerEvent(this.app.vault.on("rename", () => this.scheduleRefresh()));
    this.registerEvent(this.app.metadataCache.on("changed", () => this.scheduleRefresh()));
    this.registerEvent(this.app.workspace.on("css-change", () => void this.render()));
    // Click ripple: a ring that expands from the pointer and fades out.
    // Lives on <body> so dashboard re-renders don't cut the animation short.
    this.registerDomEvent(
      this.containerEl,
      "pointerdown",
      (e: PointerEvent) => {
        // A water drop: a quick splash at the centre, then three
        // staggered rings that slow down, thin out and fade as they spread.
        const r = document.body.createSpan({ cls: "ed-click-ripple" });
        r.style.left = `${e.clientX}px`;
        r.style.top = `${e.clientY}px`;
        r.createSpan({ cls: "ed-ripple-splash" });
        for (let i = 0; i < 3; i++) {
          const ring = r.createSpan({ cls: "ed-ripple-ring" });
          ring.style.animationDelay = `${i * 0.16}s`;
        }
        window.setTimeout(() => r.remove(), 1600);
      },
      { passive: true }
    );
    await this.render();
  }

  async onClose() {
    this.runCleanups();
  }

  private runCleanups() {
    this.cleanups.forEach((fn) => {
      try {
        fn();
      } catch {
        /* ignore */
      }
    });
    this.cleanups = [];
  }

  /** Coalesces bursts of vault events into a single re-render. */
  scheduleRefresh() {
    if (this.pendingRefresh !== null) window.clearTimeout(this.pendingRefresh);
    this.pendingRefresh = window.setTimeout(() => {
      this.pendingRefresh = null;
      void this.render();
    }, 1200);
  }

  async render() {
    const token = ++this.renderToken;
    this.runCleanups();

    const container = this.containerEl.children[1] as HTMLElement;
    // Every mutation re-renders, so keep the reading position instead of
    // snapping back to the top each time a checkbox is ticked.
    const prevScroll =
      (container.querySelector(".ed-scroll-root") as HTMLElement | null)?.scrollTop ?? 0;
    container.empty();
    container.addClass("elegant-dashboard");

    const settings = this.plugin.settings;
    const t = this.plugin.strings();

    const ctx: Ctx = {
      app: this.app,
      data: this.plugin.data,
      t,
      settings,
      save: () => this.plugin.saveSettings(),
      refresh: () => void this.render(),
      onCleanup: (fn) => this.cleanups.push(fn),
      focus: this.plugin.focus,
      navigate: (page) => {
        this.page = page;
        void this.render();
      },
    };

    container.style.setProperty("--ed-card-alpha", String(settings.cardOpacity));
    container.style.setProperty("--ed-glass-blur", `${settings.glassBlur}px`);
    container.toggleClass("is-glass", settings.liquidGlass);
    this.applyBackground(container);

    const scroll = container.createDiv({ cls: "ed-scroll-root" });
    // On the home layout the navbar is drawn inside the sheet (see below).
    const homeSheet = this.page === "dashboard" && settings.overviewLayout === "home";
    if (!homeSheet) this.renderNavbar(scroll, ctx);
    const grid = scroll.createDiv({ cls: "ed-modules" });

    const loading = grid.createDiv({ cls: "ed-loading", text: "…" });

    // Async data first, so a slow vault does not block the shell.
    const [tasks, vaultStats] = await Promise.all([
      this.plugin.data.getTasks(),
      this.plugin.data.getVaultStats(),
    ]);
    if (token !== this.renderToken) return; // superseded by a newer render
    loading.remove();

    const activity = this.plugin.data.getActivity();
    const projects = this.plugin.data.getProjects();
    const buckets = this.plugin.data.bucketTasks(tasks);
    const counts = this.plugin.data.countCompletions(tasks);
    const months = this.plugin.data.monthKeys();

    const guard = (label: string, fn: () => void) => {
      try {
        fn();
      } catch (err) {
        console.error(`[elegant-dashboard] "${label}" failed`, err);
        grid.createDiv({ cls: "ed-card ed-error", text: `⚠️ ${label}: ${String(err)}` });
      }
    };

    if (this.page === "projects") {
      guard("projects", () => renderProjects(grid, ctx, projects, { showDone: true }));
      guard("gantt", () => renderGantt(grid, ctx, projects));
      guard("taskboard", () => renderTaskboard(grid, ctx, counts));
    } else if (this.page === "tasks") {
      guard("taskboard", () => renderTaskboard(grid, ctx, counts));
      guard("taskDetails", () => renderTaskDetails(grid, ctx, buckets, { full: true }));
    } else if (this.page === "deadlines") {
      guard("agenda", () => renderAgenda(grid, ctx, tasks));
      guard("deadlines", () => renderDeadlineCalendar(grid, ctx));
    } else if (this.page === "habits") {
      guard("habits", () => renderHabitsPage(grid, ctx));
    } else if (this.page === "language") {
      guard("language", () => renderLanguagePage(grid, ctx));
    } else if (this.page === "focus") {
      const row = grid.createDiv({ cls: "ed-compact-grid" });
      guard("focus", () => renderFocusTimer(row, ctx, this.plugin.focus));
      guard("clock", () => renderClock(row, ctx, this.plugin.alarms));
      guard("focusHistory", () => renderFocusHistory(grid, ctx, this.plugin.focus));
    } else if (this.page === "links") {
      guard("links", () => renderLinksPage(grid, ctx));
      const row = grid.createDiv({ cls: "ed-compact-grid" });
      guard("recent", () =>
        renderRecent(row, ctx, this.plugin.data.getRecentFiles(settings.recentLimit))
      );
      guard("custom", () => renderCustomPanels(row, ctx));
    } else if (this.page === "travel") {
      guard("travel", () => renderTravelPage(grid, ctx));
    } else {
      // Each renderer takes its own parent now instead of being bound to
      // `grid` directly, so the loop below can hand it either `grid` (a
      // full-width row) or a shared compact-group container.
      const renderers: Record<ModuleId, (parent: HTMLElement) => void> = {
        clock: (p) => renderClock(p, ctx, this.plugin.alarms),
        today: (p) => renderTodayOverview(p, ctx, buckets),
        agenda: (p) => renderAgenda(p, ctx, tasks),
        links: (p) => renderLinks(p, ctx),
        custom: (p) => renderCustomPanels(p, ctx),
        deadlines: (p) => renderDeadlines(p, ctx),
        activity: (p) => renderActivity(p, ctx, activity),
        habits: (p) => renderHabits(p, ctx),
        language: (p) => renderLanguage(p, ctx),
        courses: (p) => renderCourses(p, ctx),
        focus: (p) => renderFocusTimer(p, ctx, this.plugin.focus),
        // The overview is a report: editing lives on the Projects / Tasks pages.
        projects: (p) => renderProjects(p, ctx, projects, { readOnly: true }),
        taskboard: (p) => renderTaskboard(p, ctx, counts),
        taskDetails: (p) => renderTaskDetails(p, ctx, buckets, { readOnly: true }),
        recent: (p) =>
          renderRecent(p, ctx, this.plugin.data.getRecentFiles(settings.recentLimit)),
        stats: (p) => renderStats(p, ctx, vaultStats),
        charts: (p) => renderTrends(p, ctx, vaultStats, months),
        travel: (p) => renderTravel(p, ctx),
      };

      // Where the module rows land: the page itself, or — on the home
      // layout — the inside of the sheet, under its header.
      let host: HTMLElement = grid;
      if (settings.overviewLayout === "home") {
        scroll.addClass("is-home");
        const sheet = grid.createDiv({ cls: "ed-home" });
        const banner = settings.homeBanner.trim();
        const avatarRaw = settings.homeAvatar.trim();
        const looksLikeImage = (s: string) =>
          /^(https?:|app:|data:)/i.test(s) || /\.(png|jpe?g|gif|webp|svg)$/i.test(s);
        guard("home", () =>
          renderHomeHeader(
            sheet,
            ctx,
            {
              buckets,
              counts,
              banner:
                banner === "" || banner === BUNDLED_BACKGROUND
                  ? { kind: "bundled" }
                  : banner === "@gradient"
                    ? { kind: "gradient" }
                    : { kind: "image", url: `url("${this.resolveBackgroundUrl(banner)}")` },
              avatarUrl: looksLikeImage(avatarRaw) ? this.resolveBackgroundUrl(avatarRaw) : null,
            },
            (parent) => this.renderNavbar(parent, ctx)
          )
        );
        host = sheet.createDiv({ cls: "ed-home-modules" });
      }

      if (settings.overviewLayout === "grid") {
        // One-screen bento: the scroll root stops scrolling and becomes a
        // column (navbar + grid), the grid fills what's left, and each cell
        // scrolls on its own. Placement comes from BENTO_LAYOUT, not
        // MODULE_ORDER, because here the shape of the page is the point.
        scroll.addClass("is-bento");
        grid.addClass("is-bento");
        for (const [id, span] of BENTO_LAYOUT) {
          if (!settings.modules[id]) continue;
          const cell = host.createDiv({ cls: "ed-bento-cell" });
          cell.dataset.span = String(span);
          cell.dataset.module = id;
          guard(id, () => renderers[id](cell));
        }
        return;
      }

      // Data-only Overview, grouped into themed sections. Tools (alarms,
      // deadline editing, the timer, links …) live on their own pages.
      {
        const cn = settings.lang === "cn";
        const on = (id: ModuleId) => settings.modules[id];
        // Crisp-style panel: icon tile + title + subtitle, cards inside.
        const section = (
          parent: HTMLElement,
          title: string,
          icon = "activity",
          sub = ""
        ) => {
          const sec = parent.createDiv({ cls: "ed-section" });
          const head = sec.createDiv({ cls: "ed-section-head" });
          setIcon(head.createDiv({ cls: "ed-section-icon" }), icon);
          const txt = head.createDiv();
          txt.createDiv({ cls: "ed-section-title", text: title });
          if (sub) txt.createDiv({ cls: "ed-section-sub", text: sub });
          return sec;
        };
        /** Drops a section whose only child is its header. */
        const prune = (sec: HTMLElement) => {
          if (sec.childElementCount <= 1) sec.remove();
        };
        const row = (cls: string) => host.createDiv({ cls: `ed-sec-row ${cls}` });

        // Row A — pulse, full width (chart + review metrics side by side)
        const rowA = row("is-full");
        const sPulse = section(rowA, cn ? "知识脉冲" : "Knowledge pulse", "activity", cn ? "每日贡献分 · 环比 · 复盘" : "Daily score · trend · review");
        guard("pulse", () => renderPulse(sPulse, ctx, activity, tasks));

        // Row A2 — today (clock + completion) | focus history
        const rowA2 = row("is-today");
        const sToday = section(rowA2, cn ? "今日概况" : "Today", "sun", cn ? "时间" : "Time");
        const todayGrid = sToday.createDiv({ cls: "ed-today-pair" });
        if (on("clock")) guard("clock", () => renderAnalogClock(todayGrid, ctx));
        if (settings.overviewLayout !== "home" && on("today"))
          guard("today", () => renderTodayOverview(todayGrid, ctx, buckets));
        if (todayGrid.childElementCount === 0) sToday.remove();
        const sTime = section(rowA2, cn ? "专注投入" : "Focus", "timer", cn ? "专注时长 · 分布" : "Minutes · spread");
        guard("focusHistory", () => renderFocusHistory(sTime, ctx, this.plugin.focus, { chartOnly: true }));

        // Row B — notes & writing, full width
        const rowB = row("is-full");
        const sNotes = section(rowB, cn ? "笔记与写作" : "Notes & writing", "pen-line", cn ? "活动热力图 · 字数趋势 · 课程" : "Heatmap · words · courses");
        if (on("activity")) guard("activity", () => renderActivity(sNotes, ctx, activity, tasks));
        if (on("charts") || on("stats")) {
          const r = sNotes.createDiv({ cls: "ed-charts-row" });
          if (on("stats")) {
            const col = r.createDiv({ cls: "ed-sidebar-col" });
            guard("stats", () => renderStats(col, ctx, vaultStats));
          }
          if (on("charts")) {
            const main = r.createDiv({ cls: "ed-charts-main" });
            guard("charts", () => renderTrends(main, ctx, vaultStats, months));
          }
        }
        prune(sNotes);

        // Row C — habits | projects
        const rowC = row("is-half");
        const sHabit = section(rowC, cn ? "习惯" : "Habits", "flame", cn ? "打卡记录" : "Check-ins");
        if (on("habits")) guard("habits", () => renderHabits(sHabit, ctx, { readOnly: true }));
        prune(sHabit);
        const sProj = section(rowC, cn ? "项目进度" : "Projects", "folder-kanban", cn ? "进行中" : "In progress");
        if (on("projects"))
          guard("projects", () => renderProjects(sProj, ctx, projects, { readOnly: true }));
        prune(sProj);

        // Row D — vocab | courses
        const rowD = row("is-half");
        const sLang = section(rowD, cn ? "生词" : "Vocabulary", "languages", cn ? "复习 · 掌握" : "Review · mastery");
        if (on("language")) guard("language", () => renderLanguage(sLang, ctx));
        prune(sLang);
        const sCourse = section(rowD, cn ? "课程" : "Courses", "graduation-cap", cn ? "学期进度" : "Semester");
        if (on("courses")) guard("courses", () => renderCourses(sCourse, ctx));
        prune(sCourse);

        // Row E — travel map, full width
        const rowE = row("is-full");
        const sTravel = section(rowE, cn ? "旅行足迹" : "Travel", "plane", cn ? "去过的国家" : "Countries visited");
        if (on("travel")) guard("travel", () => renderTravel(sTravel, ctx));
        prune(sTravel);

        host.querySelectorAll(".ed-sec-row").forEach((r) => {
          if (r.childElementCount === 0) r.remove();
          else if (r.childElementCount === 1) r.addClass("is-single");
        });

        if (prevScroll > 0) scroll.scrollTop = prevScroll;
        return;
      }

      // Consecutive enabled COMPACT_MODULES share one responsive grid row;
      // anything else (a heatmap, three columns of tasks, a chart with its
      // own internal columns) gets the full card width. Grouping by position
      // in MODULE_ORDER means toggling a module reshuffles its neighbours
      // automatically instead of needing hand-picked pairs.
      let pendingCompact: ModuleId[] = [];
      const flushCompact = () => {
        if (pendingCompact.length === 0) return;
        const row = host.createDiv({ cls: "ed-compact-grid" });
        for (const id of pendingCompact) guard(id, () => renderers[id](row));
        pendingCompact = [];
      };

      // Recent and Stats are held back rather than flowing through the
      // compact grid: they land beside Charts instead, stacked in a narrow
      // column next to it (see SIDEBAR_MODULES) — two short cards read
      // better next to one tall one than under it, full-width and mostly
      // empty at the sides.
      let pendingSidebar: ModuleId[] = [];
      const renderSidebar = (parent: HTMLElement) => {
        const col = parent.createDiv({ cls: "ed-sidebar-col" });
        for (const id of pendingSidebar) guard(id, () => renderers[id](col));
        pendingSidebar = [];
      };

      for (const id of MODULE_ORDER) {
        if (!settings.modules[id]) continue;
        // The KPI tiles up top already carry the Today card's three facts.
        if (settings.overviewLayout === "home" && id === "today") continue;
        if (COMPACT_MODULES.includes(id)) {
          pendingCompact.push(id);
        } else if (SIDEBAR_MODULES.includes(id)) {
          pendingSidebar.push(id);
        } else if (id === "charts" && pendingSidebar.length > 0) {
          flushCompact();
          const row = host.createDiv({ cls: "ed-charts-row" });
          // Sidebar is *appended* first — even though it *displays* second,
          // via CSS `order` — so its real height is already in the DOM
          // before Charts measures how tall it can draw itself. Charts'
          // canvas sizing reads its wrapper's clientHeight synchronously
          // during render, which forces a layout pass right then; if the
          // sidebar weren't there yet, that pass would size the canvas
          // against an empty sibling and undershoot.
          renderSidebar(row);
          const main = row.createDiv({ cls: "ed-charts-main" });
          guard(id, () => renderers[id](main));
        } else {
          flushCompact();
          guard(id, () => renderers[id](host));
        }
      }
      flushCompact();
      // Charts was off, or never reached (both possible if a user disables
      // it but keeps Recent/Stats) — fall back to the ordinary compact row
      // rather than dropping them.
      if (pendingSidebar.length > 0) {
        const row = host.createDiv({ cls: "ed-compact-grid" });
        for (const id of pendingSidebar) guard(id, () => renderers[id](row));
      }
    }

    if (prevScroll > 0) scroll.scrollTop = prevScroll;
  }

  private applyBackground(container: HTMLElement) {
    const raw = this.plugin.settings.backgroundImage.trim();
    container.querySelector(".ed-bg")?.remove();
    if (!raw) {
      container.removeClass("has-bg");
      return;
    }
    container.addClass("has-bg");
    const bg = container.createDiv({ cls: "ed-bg" });
    if (raw === GRADIENT_BACKGROUND) {
      bg.addClass("ed-bg-gradient");
    } else if (raw === BUNDLED_BACKGROUND) {
      // Baked into styles.css as a data URI instead of shipped as a loose
      // background.jpg: Obsidian's Community Plugins installer only ever
      // fetches main.js/manifest.json/styles.css from a release, so a
      // separate image asset would silently be missing for anyone who did
      // not install by cloning the repo.
      bg.addClass("ed-bg-bundled");
    } else {
      bg.style.backgroundImage = `url("${this.resolveBackgroundUrl(raw)}")`;
    }
    bg.style.opacity = String(this.plugin.settings.backgroundOpacity);
    // Blur bleeds transparent at the edges; oversize the layer by the blur
    // radius so the fade stays off-screen.
    const blur = Math.max(0, this.plugin.settings.backgroundBlur);
    if (blur > 0) {
      bg.style.filter = `blur(${blur}px)`;
      bg.style.inset = `-${blur * 2}px`;
    }
  }

  /**
   * Accepts either a remote URL or a vault-relative path. Local paths are turned
   * into `app://` resource URLs so the image works offline.
   */
  private resolveBackgroundUrl(raw: string): string {
    const escape = (s: string) => s.replace(/["\\]/g, "\\$&");
    if (/^(https?:|data:|app:|file:)/i.test(raw)) return escape(raw);
    try {
      return escape(this.app.vault.adapter.getResourcePath(raw.replace(/^\/+/, "")));
    } catch {
      return escape(raw);
    }
  }

  private renderNavbar(parent: HTMLElement, ctx: Ctx) {
    const { t, settings } = ctx;
    const nav = parent.createDiv({ cls: "ed-navbar" });

    // Page switcher — stays inside the plugin instead of opening the notes.
    const links = nav.createDiv({ cls: "ed-nav-links" });
    const mkPage = (page: Page, label: string) => {
      // Icon tile + label, the same look as the Overview section headers.
      const text = label.slice(label.indexOf(" ") + 1); // drop the emoji
      const b = links.createEl("button", { cls: "ed-nav-link" });
      setIcon(b.createSpan({ cls: "ed-nav-icon" }), NAV_ICONS[page]);
      b.createSpan({ cls: "ed-nav-text", text });
      if (this.page === page) b.addClass("is-active");
      b.onclick = () => {
        if (this.page === page) return;
        this.page = page;
        void this.render();
      };
    };
    mkPage("dashboard", `🏠 ${t.overview}`);
    mkPage("projects", `📋 ${t.projects}`);
    mkPage("tasks", `✅ ${t.tasks}`);
    mkPage("deadlines", `⏳ ${t.deadlines}`);
    mkPage("habits", `🔥 ${t.habits}`);
    mkPage("language", `🌍 ${t.language}`);
    mkPage("focus", `⏱️ ${t.focus}`);
    mkPage("links", `🔗 ${t.homeLinks}`);
    mkPage("travel", `✈️ ${t.travel}`);

    const right = nav.createDiv({ cls: "ed-nav-right" });

    // No "open note" affordance: tasks and projects live in the plugin's own
    // data file, so there is no underlying markdown to jump to.

    // Refresh + language share one cell of the page grid (see .ed-nav-tools).
    const tools = right.createDiv({ cls: "ed-nav-tools" });
    const refreshBtn = tools.createEl("button", { cls: "ed-icon-btn" });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.setAttr("aria-label", t.refresh);
    refreshBtn.onclick = () => {
      this.plugin.data.invalidate();
      void this.render();
    };

    const langWrap = tools.createDiv({ cls: "ed-lang" });
    const mkLang = (code: "cn" | "en", label: string) => {
      const s = langWrap.createSpan({ cls: "ed-lang-opt", text: label });
      if (settings.lang === code) s.addClass("is-active");
      s.onclick = async () => {
        if (settings.lang === code) return;
        this.plugin.settings.lang = code;
        await this.plugin.saveSettings();
        void this.render();
      };
    };
    mkLang("cn", "中");
    langWrap.createSpan({ cls: "ed-lang-sep", text: "/" });
    mkLang("en", "En");

    // Light / dark in the same segmented style as 中 / En, right after it.
    const themeWrap = tools.createDiv({ cls: "ed-lang ed-theme" });
    const isDark = document.body.hasClass("theme-dark");
    const mkTheme = (dark: boolean, icon: string) => {
      const s = themeWrap.createSpan({ cls: "ed-lang-opt" });
      setIcon(s, icon);
      if (isDark === dark) s.addClass("is-active");
      s.onclick = () => {
        if (isDark !== dark) toggleTheme(this.app);
      };
    };
    mkTheme(false, "sun");
    themeWrap.createSpan({ cls: "ed-lang-sep", text: "/" });
    mkTheme(true, "moon");
  }
}
