import { setIcon } from "obsidian";

/**
 * Replaces emoji in the plugin's UI with Lucide line icons, so every module
 * shares the look of the navbar and section headers. Done as one DOM pass
 * (plus a MutationObserver for parts that redraw themselves) rather than by
 * editing ~200 string literals: strings, reports and Notices keep their
 * emoji, only what is rendered inside the plugin's own surfaces changes.
 */
export const EMOJI_ICONS: Record<string, string> = {
  "✅": "check-circle-2",
  "✓": "check",
  "✔️": "check",
  "✔": "check",
  "✗": "x",
  "✘": "x",
  "❌": "x-circle",
  "☑️": "check-square",
  "🔥": "flame",
  "⏳": "hourglass",
  "⌛": "hourglass",
  "⚠️": "alert-triangle",
  "⚠": "alert-triangle",
  "⏱️": "timer",
  "⏱": "timer",
  "⏲️": "timer-reset",
  "⏲": "timer-reset",
  "⏰": "alarm-clock",
  "🍅": "alarm-clock",
  "🔁": "repeat",
  "🔀": "shuffle",
  "🎉": "party-popper",
  "🌍": "globe",
  "🌎": "globe",
  "🌏": "globe",
  "🎯": "target",
  "🧊": "snowflake",
  "📖": "book-open",
  "📚": "library",
  "📅": "calendar",
  "📆": "calendar",
  "🗓️": "calendar-days",
  "🗓": "calendar-days",
  "📌": "pin",
  "📍": "map-pin",
  "📊": "bar-chart-3",
  "📈": "trending-up",
  "🔗": "link",
  "📝": "pencil-line",
  "✍️": "pen-line",
  "⏸": "pause",
  "⏸️": "pause",
  "▶️": "play",
  "📋": "clipboard-list",
  "⬜": "square",
  "⚪": "circle",
  "✈️": "plane",
  "✈": "plane",
  "🎲": "dices",
  "🔍": "search",
  "🪶": "feather",
  "🔊": "volume-2",
  "🏠": "home",
  "🎓": "graduation-cap",
  "🧱": "brick-wall",
  "🧩": "puzzle",
  "🗺️": "map",
  "🗺": "map",
  "🧳": "luggage",
  "💾": "save",
  "⚙️": "settings",
  "📂": "folder-open",
  "📁": "folder",
  "🏆": "trophy",
  "💡": "lightbulb",
  "⭐": "star",
  "🔔": "bell",
  "🗑️": "trash-2",
  "✏️": "pencil",
  "📎": "paperclip",
  "🧠": "brain",
  "💤": "moon",
};

const KEYS = Object.keys(EMOJI_ICONS).sort((a, b) => b.length - a.length);
const RE = new RegExp(`(${KEYS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\uFE0F?`, "gu");

/** Surfaces the pass applies to; user-chosen avatar emoji is left alone. */
const SCOPE = ".elegant-dashboard, .ed-memo, .ed-tooltip, .ed-monthly-modal";
const SKIP = ".ed-home-avatar, textarea, input, [contenteditable='true'], .ed-ico, script, style";

function iconizeTextNode(node: Text) {
  const text = node.nodeValue ?? "";
  RE.lastIndex = 0;
  if (!RE.test(text)) return;
  RE.lastIndex = 0;
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(RE)) {
    const i = m.index ?? 0;
    if (i > last) frag.appendChild(document.createTextNode(text.slice(last, i)));
    const span = document.createElement("span");
    span.className = "ed-ico";
    setIcon(span, EMOJI_ICONS[m[1]] ?? EMOJI_ICONS[m[1] + "️"]);
    frag.appendChild(span);
    // Swallow the space after the emoji: the icon has its own margin.
    last = i + m[0].length;
    if (text[last] === " ") last++;
  }
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  node.replaceWith(frag);
}

function stripAttrs(el: Element) {
  for (const a of ["placeholder", "title", "aria-label"]) {
    const v = el.getAttribute(a);
    if (v && RE.test(v)) {
      RE.lastIndex = 0;
      el.setAttribute(a, v.replace(RE, "").replace(/^\s+/, ""));
    }
    RE.lastIndex = 0;
  }
}

export function iconize(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    const p = root.parentElement;
    if (p && p.closest(SCOPE) && !p.closest(SKIP)) iconizeTextNode(root as Text);
    return;
  }
  if (!(root instanceof Element)) return;
  if (root.closest(SKIP) && !root.matches(SCOPE)) return;
  const inScope = !!root.closest(SCOPE) || !!root.querySelector(SCOPE);
  if (!inScope) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = (n as Text).parentElement;
    if (p && p.closest(SCOPE) && !p.closest(SKIP)) texts.push(n as Text);
  }
  texts.forEach(iconizeTextNode);
  root.querySelectorAll("[placeholder],[title],[aria-label]").forEach((el) => {
    if (el.closest(SCOPE)) stripAttrs(el);
  });
}

/** True when a mutated node is, contains, or sits inside plugin UI. */
function touchesScope(n: Node): boolean {
  const el = n instanceof Element ? n : n.parentElement;
  if (!el) return false;
  return !!el.closest(SCOPE) || !!el.querySelector?.(SCOPE);
}

/** Watches for plugin UI being (re)drawn; returns the disconnect function.
 *  Mutations outside the plugin's own containers are skipped cheaply. */
export function startIconizer(): () => void {
  iconize(document.body);
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "characterData") {
        if (touchesScope(r.target)) iconize(r.target);
      } else r.addedNodes.forEach((n) => touchesScope(n) && iconize(n));
    }
  });
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => mo.disconnect();
}
