import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import type DashboardPlugin from "./main";
import { MemoItem } from "./types";
import { addDays, startOfDay, startOfIsoWeek, toKey } from "./dates";

export const VIEW_TYPE_MEMO = "elegant-dashboard-memo";

type Filter = "all" | "review" | "wander" | "tags";

const TAG_RE = /(^|\s)#([^\s#.,;:!?，。；：！？]+)/g;

export function memoTags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TAG_RE)) out.add(m[2]);
  return [...out];
}

/** Days with at least one memo, counted back from today (or yesterday). */
function memoStreak(memos: MemoItem[]): number {
  const days = new Set(memos.map((m) => toKey(new Date(m.createdAt))));
  let d = startOfDay(new Date());
  if (!days.has(toKey(d))) d = addDays(d, -1);
  let n = 0;
  while (days.has(toKey(d))) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}

/**
 * Sidebar quick-capture: write a thought, tag it with #words, and look back
 * through them by day, by tag, by "on this day", or at random ("wander").
 */
export class MemoView extends ItemView {
  private filter: Filter = "all";
  private tag: string | null = null;
  private query = "";
  private wanderId: string | null = null;
  private draft = "";

  constructor(leaf: WorkspaceLeaf, private plugin: DashboardPlugin) {
    super(leaf);
  }
  getViewType() {
    return VIEW_TYPE_MEMO;
  }
  getDisplayText() {
    return this.cn ? "速记" : "Memos";
  }
  getIcon() {
    return "feather";
  }
  private get cn() {
    return this.plugin.settings.lang === "cn";
  }
  private get memos(): MemoItem[] {
    const s = this.plugin.settings;
    if (!Array.isArray(s.memos)) s.memos = [];
    return s.memos;
  }

  async onOpen() {
    this.render();
  }

  private async save() {
    await this.plugin.saveSettings();
    this.plugin.refreshViews();
  }

  render() {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("ed-memo");
    const cn = this.cn;

    // ---- composer
    const box = root.createDiv({ cls: "ed-memo-compose" });
    const ta = box.createEl("textarea", {
      cls: "ed-memo-input",
      attr: { placeholder: cn ? "现在的想法是…" : "What's on your mind…", rows: "4" },
    });
    ta.value = this.draft;
    ta.oninput = () => (this.draft = ta.value);
    const bar = box.createDiv({ cls: "ed-memo-bar" });
    const tagBtn = bar.createEl("button", { cls: "ed-memo-tool", attr: { "aria-label": "#" } });
    setIcon(tagBtn, "hash");
    tagBtn.onclick = () => {
      ta.setRangeText(" #", ta.selectionStart, ta.selectionEnd, "end");
      ta.focus();
    };
    const listBtn = bar.createEl("button", { cls: "ed-memo-tool", attr: { "aria-label": "list" } });
    setIcon(listBtn, "list");
    listBtn.onclick = () => {
      ta.setRangeText("\n- ", ta.selectionStart, ta.selectionEnd, "end");
      ta.focus();
    };
    bar.createDiv({ cls: "ed-memo-hint", text: "⌘ ↵" });
    const send = bar.createEl("button", { cls: "ed-memo-send", attr: { "aria-label": "send" } });
    setIcon(send, "arrow-up");
    const submit = async () => {
      const text = ta.value.trim();
      if (!text) return;
      this.memos.unshift({ id: Date.now().toString(36), text, createdAt: new Date().toISOString() });
      this.draft = "";
      await this.save();
      this.render();
      (this.containerEl.querySelector(".ed-memo-input") as HTMLTextAreaElement | null)?.focus();
    };
    send.onclick = () => void submit();
    ta.onkeydown = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void submit();
      }
    };

    // ---- stats + heatmap
    const memos = this.memos;
    const allTags = new Map<string, number>();
    for (const m of memos) for (const t of memoTags(m.text)) allTags.set(t, (allTags.get(t) || 0) + 1);
    const stats = root.createDiv({ cls: "ed-memo-stats" });
    stats.createSpan({ cls: "ed-memo-count", text: String(memos.length) });
    stats.createSpan({
      text: cn
        ? ` 条 · ${allTags.size} 标签 · 连续 ${memoStreak(memos)} 天`
        : ` memos · ${allTags.size} tags · ${memoStreak(memos)}-day streak`,
    });
    this.renderHeatmap(root, memos);

    // ---- filters
    const tabs = root.createDiv({ cls: "ed-memo-tabs" });
    const mk = (f: Filter, label: string) => {
      const b = tabs.createEl("button", { cls: "ed-memo-tab", text: label });
      b.toggleClass("is-active", this.filter === f);
      b.onclick = () => {
        this.filter = f;
        if (f === "wander") this.wanderId = null;
        if (f !== "tags") this.tag = null;
        this.render();
      };
    };
    mk("all", cn ? "全部" : "All");
    mk("review", cn ? "回顾" : "Review");
    mk("wander", cn ? "漫步" : "Wander");
    mk("tags", cn ? "标签" : "Tags");
    const search = tabs.createEl("input", {
      cls: "ed-memo-search",
      attr: { type: "search", placeholder: cn ? "搜索" : "Search" },
    });
    search.value = this.query;
    search.oninput = () => {
      this.query = search.value;
      this.renderList(list);
    };

    if (this.filter === "tags") {
      const chips = root.createDiv({ cls: "ed-memo-tagchips" });
      [...allTags.entries()]
        .sort((a, b) => b[1] - a[1])
        .forEach(([t, n]) => {
          const c = chips.createEl("button", { cls: "ed-memo-tagchip", text: `#${t} ${n}` });
          c.toggleClass("is-active", this.tag === t);
          c.onclick = () => {
            this.tag = this.tag === t ? null : t;
            this.render();
          };
        });
      if (allTags.size === 0) chips.createDiv({ cls: "ed-memo-empty", text: cn ? "还没有标签，写 #标签 试试" : "No tags yet — try #tag" });
    }

    const list = root.createDiv({ cls: "ed-memo-list" });
    this.renderList(list);
  }

  private renderHeatmap(parent: HTMLElement, memos: MemoItem[]) {
    const counts: Record<string, number> = {};
    for (const m of memos) {
      const k = toKey(new Date(m.createdAt));
      counts[k] = (counts[k] || 0) + 1;
    }
    const weeks = 18;
    const today = startOfDay(new Date());
    const start = addDays(startOfIsoWeek(today), -7 * (weeks - 1));
    const grid = parent.createDiv({ cls: "ed-memo-heat" });
    for (let w = 0; w < weeks; w++) {
      const col = grid.createDiv({ cls: "ed-memo-heat-col" });
      for (let d = 0; d < 7; d++) {
        const day = addDays(start, w * 7 + d);
        const cell = col.createDiv({ cls: "ed-memo-heat-cell" });
        if (day > today) {
          cell.addClass("is-future");
          continue;
        }
        const n = counts[toKey(day)] || 0;
        cell.dataset.level = String(n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 5 ? 3 : 4);
        cell.title = `${toKey(day)} · ${n}`;
      }
    }
  }

  private visible(): MemoItem[] {
    let xs = this.memos;
    if (this.filter === "review") {
      // On this day: same day-of-month in earlier months, plus 7/30/365 days ago.
      const today = new Date();
      const keys = new Set([7, 30, 90, 180, 365].map((n) => toKey(addDays(startOfDay(today), -n))));
      xs = xs.filter((m) => {
        const d = new Date(m.createdAt);
        const k = toKey(d);
        return keys.has(k) || (d.getDate() === today.getDate() && k !== toKey(today));
      });
    } else if (this.filter === "wander") {
      if (xs.length === 0) return [];
      let pick = xs.find((m) => m.id === this.wanderId);
      if (!pick) {
        pick = xs[Math.floor(Math.random() * xs.length)];
        this.wanderId = pick.id;
      }
      xs = [pick];
    } else if (this.filter === "tags" && this.tag) {
      const t = this.tag;
      xs = xs.filter((m) => memoTags(m.text).includes(t));
    }
    const q = this.query.trim().toLowerCase();
    if (q) xs = xs.filter((m) => m.text.toLowerCase().includes(q));
    return xs;
  }

  private renderList(list: HTMLElement) {
    list.empty();
    const cn = this.cn;
    const xs = this.visible();
    if (this.filter === "wander" && this.memos.length > 0) {
      const again = list.createEl("button", { cls: "ed-memo-again", text: cn ? "🎲 再漫步一条" : "🎲 Another one" });
      again.onclick = () => {
        this.wanderId = null;
        this.renderList(list);
      };
    }
    if (xs.length === 0) {
      list.createDiv({
        cls: "ed-memo-empty",
        text:
          this.filter === "review"
            ? cn ? "今天没有可回顾的旧速记" : "Nothing from this day in the past"
            : cn ? "还没有速记" : "No memos yet",
      });
      return;
    }
    const todayKey = toKey(new Date());
    const yKey = toKey(addDays(new Date(), -1));
    let lastDay = "";
    for (const m of xs) {
      const d = new Date(m.createdAt);
      const k = toKey(d);
      if (k !== lastDay) {
        lastDay = k;
        const label =
          k === todayKey ? (cn ? "今天" : "Today") : k === yKey ? (cn ? "昨天" : "Yesterday") : cn ? `${d.getMonth() + 1}月${d.getDate()}日` : k;
        list.createDiv({ cls: "ed-memo-day", text: label });
      }
      const item = list.createDiv({ cls: "ed-memo-item" });
      const head = item.createDiv({ cls: "ed-memo-time" });
      head.createSpan({ text: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` });
      const del = head.createEl("button", { cls: "ed-memo-del", attr: { "aria-label": "delete" } });
      setIcon(del, "trash-2");
      del.onclick = async () => {
        const i = this.memos.findIndex((x) => x.id === m.id);
        if (i < 0) return;
        const [removed] = this.memos.splice(i, 1);
        await this.save();
        this.render();
        const n = new Notice(cn ? "已删除 · 点此撤销" : "Deleted · click to undo", 5000);
        n.noticeEl.onclick = async () => {
          this.memos.splice(i, 0, removed);
          await this.save();
          this.render();
          n.hide();
        };
      };
      const body = item.createDiv({ cls: "ed-memo-text" });
      // Plain text with #tags as clickable chips.
      let last = 0;
      for (const mt of m.text.matchAll(TAG_RE)) {
        const start = (mt.index ?? 0) + mt[1].length;
        body.appendText(m.text.slice(last, start));
        const chip = body.createSpan({ cls: "ed-memo-tag", text: `#${mt[2]}` });
        chip.onclick = () => {
          this.filter = "tags";
          this.tag = mt[2];
          this.render();
        };
        last = start + mt[2].length + 1;
      }
      body.appendText(m.text.slice(last));
    }
  }
}
