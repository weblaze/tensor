"use client";
// The office's working layer: runs in-place changes (with an undo bar), the right-click menu,
// search (Ctrl+K) and the shortcut list (?). Pages describe their menus as data-menu JSON.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { runCommand, searchIndex } from "@/app/(office)/commands";
import type { Command, CommandResult, MenuItem, MenuSpec, SearchItem } from "@/lib/commands";
import { Icon } from "./Icon";

interface Toast { id: number; tone: "ok" | "error"; message: string; undo?: Command; follow?: CommandResult["follow"]; link?: CommandResult["link"] }
interface OpenMenu { spec: MenuSpec; x: number; y: number; row: Element | null }

interface Bench {
  run: (c: Command, opts?: { quiet?: boolean }) => Promise<CommandResult>;
  say: (message: string, tone?: Toast["tone"]) => void;
  openMenu: (spec: MenuSpec, x: number, y: number, row?: Element | null) => void;
  busy: boolean;
}

const Ctx = createContext<Bench | null>(null);

export function useBench(): Bench {
  const b = useContext(Ctx);
  if (!b) throw new Error("useBench outside Workbench");
  return b;
}

const PAGES: SearchItem[] = [
  { group: "Pages", label: "Today", detail: "What needs you", href: "/" },
  { group: "Pages", label: "Inbox", detail: "Site updates to review", href: "/inbox" },
  { group: "Pages", label: "Projects", href: "/projects" },
  { group: "Pages", label: "Plan a new project", href: "/projects/new" },
  { group: "Pages", label: "People", href: "/people" },
  { group: "Pages", label: "Templates", href: "/settings/templates" },
  { group: "Pages", label: "Settings", detail: "Autopilot, messages, checks", href: "/settings" },
  { group: "Pages", label: "My account", href: "/me" },
];

function parseMenu(el: Element | null): MenuSpec | null {
  const raw = el?.getAttribute("data-menu");
  if (!raw) return null;
  try { return JSON.parse(raw) as MenuSpec; } catch { return null; }
}

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable='true']");
}

export function Workbench({ children, manage }: { children: React.ReactNode; manage: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, setToast] = useState<Toast | null>(null);
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const [search, setSearch] = useState(false);
  const [help, setHelp] = useState(false);
  const lastUndo = useRef<Command | null>(null);
  const seq = useRef(0);

  const say = useCallback((message: string, tone: Toast["tone"] = "ok") => setToast({ id: ++seq.current, tone, message }), []);

  const run = useCallback(async (c: Command, opts: { quiet?: boolean } = {}) => {
    let res: CommandResult;
    try { res = await runCommand(c); } catch { res = { ok: false, message: "Could not reach Tensor. Check the connection and try again." }; }
    if (!res.ok) setToast({ id: ++seq.current, tone: "error", message: res.message ?? "That didn't work" });
    else {
      lastUndo.current = res.undo ?? null;
      if (!opts.quiet || res.undo || res.follow || res.link) setToast({ id: ++seq.current, tone: "ok", message: res.message ?? "Saved", undo: res.undo, follow: res.follow, link: res.link });
    }
    start(() => { if (res.ok && res.href) router.push(res.href); else router.refresh(); });
    return res;
  }, [router]);

  const openMenu = useCallback((spec: MenuSpec, x: number, y: number, row: Element | null = null) => setOpen({ spec, x, y, row }), []);

  // Toasts fade after a while; errors and ones with an undo stay longer.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast((x) => (x?.id === toast.id ? null : x)), toast.link ? 20000 : toast.undo || toast.follow || toast.tone === "error" ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    function onContext(e: MouseEvent) {
      const target = e.target as Element;
      // Shift + right-click, and right-click in a text field, keep the browser's own menu (paste, spelling).
      if (e.shiftKey || isTyping(target) || target.closest("[data-native-menu], video, audio")) return;
      if (target.closest(".overlay, .menu")) { e.preventDefault(); return; }
      const row = target.closest("[data-menu]");
      const spec = parseMenu(row);
      const items: MenuItem[] = [];
      const selected = window.getSelection()?.toString().trim() ?? "";
      if (selected) {
        items.push({ label: "Copy", icon: "copy", copy: selected, hint: "Ctrl C" });
        if (manage) items.push({ label: `Search for “${selected.slice(0, 24)}${selected.length > 24 ? "…" : ""}”`, icon: "search", run: () => { setSearch(true); queueMicrotask(() => window.dispatchEvent(new CustomEvent("tensor:search", { detail: selected }))); } });
        items.push({ sep: true });
      }
      if (spec) items.push(...spec.items, { sep: true });
      const link = target.closest("a[href]") as HTMLAnchorElement | null;
      if (link && !spec?.items.some((i) => i.href === link.getAttribute("href"))) {
        items.push(
          { label: "Open", icon: "external", href: link.getAttribute("href")! },
          { label: "Open in a new tab", newTab: true, href: link.href },
          { label: "Copy link", icon: "copy", copy: link.href },
          { sep: true },
        );
      }
      items.push(
        { label: "Back", icon: "back", run: () => router.back(), hint: "Alt ←" },
        { label: "Reload", icon: "refresh", run: () => router.refresh() },
        { label: "Copy link to this page", icon: "copy", copy: window.location.href },
      );
      if (manage) items.push({ label: "Search Tensor", icon: "search", run: () => setSearch(true), hint: "Ctrl K" });
      items.push({ label: "Keyboard shortcuts", icon: "text", run: () => setHelp(true), hint: "?" });
      e.preventDefault();
      setOpen({ spec: { title: spec?.title ?? "", items }, x: e.clientX, y: e.clientY, row });
    }
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && manage) { e.preventDefault(); setSearch((s) => !s); return; }
      if (isTyping(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && lastUndo.current) {
        e.preventDefault();
        const u = lastUndo.current;
        lastUndo.current = null;
        void run(u);
        return;
      }
      if (e.key === "?" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setHelp(true); }
      if (e.key === "/" && manage && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setSearch(true); }
    }
    document.addEventListener("contextmenu", onContext);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("contextmenu", onContext); window.removeEventListener("keydown", onKey); };
  }, [manage, router, run]);

  const bench = useMemo(() => ({ run, say, openMenu, busy }), [run, say, openMenu, busy]);

  return (
    <Ctx.Provider value={bench}>
      {children}
      {open ? <Menu menu={open} onClose={() => setOpen(null)} /> : null}
      {search ? <Search onClose={() => setSearch(false)} /> : null}
      {help ? <Help onClose={() => setHelp(false)} /> : null}
      <div className="toast-zone" aria-live="polite">
        {toast ? (
          <div key={toast.id} className={`toast${toast.tone === "error" ? " toast--error" : ""}`} role={toast.tone === "error" ? "alert" : "status"}>
            <Icon name={toast.tone === "error" ? "alert" : "check"} />
            <span className="toast__msg">{toast.message}</span>
            {toast.link ? <a className="toast__btn" href={toast.link.href} target="_blank" rel="noreferrer" onClick={() => setToast(null)}>{toast.link.label}</a> : null}
            {toast.follow ? <button className="toast__btn" onClick={() => { const f = toast.follow!; setToast(null); void run(f.command); }}>{toast.follow.label}</button> : null}
            {toast.undo ? <button className="toast__btn" onClick={() => { const u = toast.undo!; setToast(null); lastUndo.current = null; void run(u); }}>Undo</button> : null}
            <button className="toast__close" aria-label="Dismiss" onClick={() => setToast(null)}><Icon name="x" size="sm" /></button>
          </div>
        ) : null}
      </div>
    </Ctx.Provider>
  );
}

// ---------- Context menu ----------

function Menu({ menu, onClose }: { menu: OpenMenu; onClose: () => void }) {
  const { run, say } = useBench();
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: menu.x, y: menu.y });
  const [sub, setSub] = useState<number | null>(null);
  const [armed, setArmed] = useState<number | null>(null);
  const items = useMemo(() => {
    // No separators at the ends or twice in a row.
    const out: MenuItem[] = [];
    for (const it of menu.spec.items) {
      if (it.sep && (!out.length || out[out.length - 1].sep)) continue;
      out.push(it);
    }
    while (out.length && out[out.length - 1].sep) out.pop();
    return out;
  }, [menu.spec.items]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>("[role=menuitem]:not([disabled])")?.focus();
  }, [menu.x, menu.y]);

  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const scrolled = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [onClose]);

  function act(it: MenuItem, i: number) {
    if (it.disabled || it.sep) return;
    if (it.items) { setSub(i); focusSub(); return; }
    if (it.confirm && armed !== i) { setArmed(i); return; }
    onClose();
    if (it.run) it.run();
    else if (it.copy !== undefined) {
      navigator.clipboard.writeText(it.copy).then(() => say("Copied"), () => say("Copy is blocked in this browser", "error"));
    } else if (it.command) void run(it.command);
    else if (it.edit) {
      const target = menu.row?.querySelector<HTMLElement>(`[data-edit="${CSS.escape(it.edit)}"]`);
      target?.scrollIntoView({ block: "nearest" });
      target?.click();
    } else if (it.click) {
      const target = (it.click.startsWith("#") ? document : menu.row)?.querySelector<HTMLElement>(it.click);
      target?.scrollIntoView({ block: "center" });
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) target.focus(); else target?.click();
    } else if (it.href) {
      if (it.newTab) window.open(it.href, "_blank", "noopener");
      // tel:, mailto: and other sites are not pages of this app.
      else if (/^[a-z][a-z0-9+.-]*:/i.test(it.href) && !it.href.startsWith(window.location.origin)) window.location.href = it.href;
      else router.push(it.href);
    }
  }

  function focusSub() {
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(".menu__sub [role=menuitem]:not([disabled])")?.focus());
  }

  // Keep an open submenu on screen: flip it to the left, and lift it when it runs off the bottom.
  const [flip, setFlip] = useState<{ left: boolean; up: number }>({ left: false, up: 0 });
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(".menu__sub");
    if (!el || window.innerWidth <= 640) return setFlip({ left: false, up: 0 });
    el.style.left = ""; el.style.right = ""; el.style.top = "";
    const r = el.getBoundingClientRect();
    setFlip({ left: r.right > window.innerWidth - 8, up: Math.max(0, r.bottom - (window.innerHeight - 8)) });
  }, [sub]);

  function onKey(e: React.KeyboardEvent) {
    const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])") ?? [])];
    const active = document.activeElement as HTMLButtonElement;
    const inSub = !!active?.closest(".menu__sub");
    const list = inSub ? all.filter((b) => b.closest(".menu__sub")) : all.filter((b) => !b.closest(".menu__sub"));
    const i = list.indexOf(active);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (e.key === "ArrowRight" && !inSub && active?.getAttribute("aria-haspopup")) {
      e.preventDefault();
      active.click();
    } else if (e.key === "ArrowLeft" && inSub) {
      e.preventDefault();
      const parent = active.closest(".menu__li")?.parentElement?.closest(".menu__li")?.querySelector<HTMLButtonElement>(":scope > [role=menuitem]");
      setSub(null);
      parent?.focus();
    } else if (e.key === "Tab") { e.preventDefault(); onClose(); }
  }

  return (
    <div ref={ref} className="menu" role="menu" aria-label={menu.spec.title || "Actions"} style={{ left: pos.x, top: pos.y }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {menu.spec.title ? <div className="menu__title">{menu.spec.title}</div> : null}
      <ul className="menu__list">
        {items.map((it, i) => it.sep ? <li key={i} className="menu__sep" role="separator" /> : (
          <li key={i} className="menu__li">
            <button
              type="button"
              role="menuitem"
              aria-haspopup={it.items ? "menu" : undefined}
              aria-expanded={it.items ? sub === i : undefined}
              disabled={it.disabled}
              className={`menu__item${it.danger ? " menu__item--danger" : ""}${armed === i ? " menu__item--armed" : ""}`}
              onClick={() => act(it, i)}
              onMouseEnter={() => it.items && setSub(i)}
            >
              <span className="menu__icon">{it.checked ? <Icon name="check" size="sm" /> : it.icon ? <Icon name={it.icon} size="sm" /> : null}</span>
              <span className="menu__label">{armed === i ? `${it.label}: click again to confirm` : it.label}</span>
              {it.items ? <span className="menu__hint">›</span> : it.hint ? <span className="menu__hint">{it.hint}</span> : null}
            </button>
            {it.items && sub === i ? (
              <ul className="menu__list menu__sub" role="menu" style={flip.left ? { left: "auto", right: "calc(100% - 4px)", top: -5 - flip.up } : flip.up ? { top: -5 - flip.up } : undefined}>
                {it.items.map((s, j) => s.sep ? <li key={j} className="menu__sep" role="separator" /> : (
                  <li key={j} className="menu__li">
                    <button type="button" role="menuitem" disabled={s.disabled} className={`menu__item${s.danger ? " menu__item--danger" : ""}`} onClick={() => act(s, -1 - j)}>
                      <span className="menu__icon">{s.checked ? <Icon name="check" size="sm" /> : s.icon ? <Icon name={s.icon} size="sm" /> : null}</span>
                      <span className="menu__label">{s.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="menu__foot">Shift + right-click for the browser menu</div>
    </div>
  );
}

/** The ⋯ button on a row: opens the same menu as right-clicking it (for touch screens and discoverability). */
export function MenuButton({ label = "More actions" }: { label?: string }) {
  const { openMenu } = useBench();
  return (
    <button
      type="button"
      className="tn-btn tn-btn--quiet more-btn"
      aria-label={label}
      aria-haspopup="menu"
      onClick={(e) => {
        const row = e.currentTarget.closest("[data-menu]");
        const spec = parseMenu(row);
        if (!spec) return;
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(spec, r.right - 240, r.bottom + 4, row);
      }}
    >
      <Icon name="dots" />
    </button>
  );
}

// ---------- Search ----------

function score(item: SearchItem, words: string[]): number {
  const hay = `${item.label} ${item.detail ?? ""} ${item.group}`.toLowerCase();
  let s = 0;
  for (const w of words) {
    const i = hay.indexOf(w);
    if (i < 0) return -1;
    s += i === 0 ? 3 : hay[i - 1] === " " ? 2 : 1;
  }
  return s + (item.group === "Pages" ? 1 : 0);
}

function Search({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [index, setIndex] = useState<SearchItem[] | null>(null);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    searchIndex().then(setIndex, () => setIndex([]));
    const fill = (e: Event) => setQ(String((e as CustomEvent).detail ?? ""));
    window.addEventListener("tensor:search", fill);
    return () => window.removeEventListener("tensor:search", fill);
  }, []);

  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const all = [...PAGES, ...(index ?? [])];
    if (!words.length) return PAGES;
    return all.map((x) => ({ x, s: score(x, words) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, 30).map((r) => r.x);
  }, [q, index]);

  useEffect(() => setAt(0), [q]);

  function go(item: SearchItem | undefined) {
    if (!item) return;
    onClose();
    router.push(item.href);
  }

  return (
    <div className="overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="Search Tensor">
        <div className="palette__bar">
          <Icon name="search" />
          <input
            ref={input}
            className="palette__input"
            value={q}
            placeholder="Search projects, tasks, materials, people…"
            aria-label="Search"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(results.length - 1, a + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); }
              if (e.key === "Enter") go(results[at]);
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <ul className="palette__list" role="listbox">
          {results.length === 0 ? <li className="palette__empty">{index ? "Nothing matches." : "Loading"}</li> : results.map((r, i) => (
            <li key={`${r.href}-${i}`} role="option" aria-selected={i === at}>
              <button type="button" className={`palette__item${i === at ? " palette__item--at" : ""}`} onMouseEnter={() => setAt(i)} onClick={() => go(r)}>
                <span className="palette__group">{r.group}</span>
                <span className="palette__label">{r.label}</span>
                {r.detail ? <span className="palette__detail">{r.detail}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const rows: [string, string][] = [
    ["Right-click", "Actions for whatever is under the pointer"],
    ["Shift + right-click", "The browser's own menu"],
    ["Click any underlined value", "Change it in place; Enter saves, Esc cancels"],
    ["Ctrl K  or  /", "Search projects, tasks, materials and people"],
    ["Ctrl Z", "Undo the last change"],
    ["A  /  H", "Inbox: approve or hold the top update"],
    ["?", "This list"],
  ];
  return (
    <div className="overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="Keyboard shortcuts" style={{ padding: 16 }}>
        <div className="row-between"><h2 className="tn-heading">Shortcuts</h2><button className="tn-btn tn-btn--quiet" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <dl className="kv" style={{ marginTop: 12 }}>
          {rows.map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt><span className="kbd">{k}</span></dt><dd>{v}</dd></div>)}
        </dl>
      </div>
    </div>
  );
}

/** Opens search from the top bar. */
export function SearchButton() {
  return (
    <button type="button" className="tn-btn tn-btn--quiet search-btn" aria-label="Search (Ctrl K)" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))}>
      <Icon name="search" />
      <span className="hide-sm">Search</span>
      <span className="kbd hide-sm">Ctrl K</span>
    </button>
  );
}
