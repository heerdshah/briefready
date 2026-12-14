import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { briefMarkdown } from "../engine/compose";
import { copyText, downloadPdf } from "../lib/exportBrief";
import { DUR, EASE_SMOOTH } from "../lib/motion";
import {
  deleteHistory, duplicateHistory, listHistory, listTrash, onHistoryChange, purgeTrash, renameHistory, restoreHistory,
  saveCurrent, toggleDone, toggleStar, TRASH_DAYS, type HistoryItem, type TrashItem,
} from "../lib/storage";
import AccountSettings from "./account/AccountSettings";
import {
  BOX, FIELD, IconClose, IconCopy, IconExport, IconPencil, IconRestore, IconSearch, IconStar, IconTrash, IconButton, IconGear, IconHistory, IconSignOut, PILL, PILL_SOLID, Toaster, type Toast,
} from "./account/bits";
import Footer from "./Footer";
import Navbar, { NavPills } from "./Navbar";

const stamp = (t: number) =>
  new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

type Filter = "all" | "open" | "done" | "starred";
type Tab = "history" | "trash" | "settings";
type Sort = "updated" | "newest" | "oldest" | "status";

const shortDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

const SORTS: [Sort, string][] = [
  ["updated", "Recently updated"],
  ["newest", "Newest first"],
  ["oldest", "Oldest first"],
  ["status", "Status (in progress first)"],
];

function Tick({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 transition-colors duration-200 ${
        on ? "border-[color:var(--br-green)] bg-[color:var(--br-green)] text-white" : "border-[color:var(--br-ink)]/30 text-transparent hover:border-[color:var(--br-green)]"
      }`}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3 8.5l3.2 3.2L13 4.8" />
      </svg>
    </button>
  );
}

function MessageCard({ label, tone, at, text }: { label: string; tone: string; at: number; text: string }) {
  return (
    <div className="rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/50 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <p className="text-[11.5px] font-bold tracking-[0.12em]" style={{ color: tone }}>{label}</p>
        <p className="text-[12.5px] text-[color:var(--br-ink)]/55">{stamp(at)}</p>
      </div>
      <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed">{text}</p>
    </div>
  );
}

/** Full-page user view: who is signed in, the history box, recently deleted, and settings. */
export default function AccountPage({
  user,
  onHome,
  onWorkspace,
  onSignOut,
  onUserChanged,
}: {
  user: string;
  onHome: () => void;
  onWorkspace: () => void;
  onSignOut: () => void;
  onUserChanged: (name: string) => void;
}) {
  const [items, setItems] = useState<HistoryItem[]>(() => listHistory(user));
  const [trash, setTrash] = useState<TrashItem[]>(() => listTrash(user));
  const [tab, setTab] = useState<Tab>("history");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("updated");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({}); // follow-ups stay hidden until "Show messages" is clicked
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);         // which brief's export menu is open
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const refresh = () => { setItems(listHistory(user)); setTrash(listTrash(user)); };
    refresh();
    return onHistoryChange(refresh);
  }, [user]);

  useEffect(() => {
    if (!sortOpen) return;
    const close = () => setSortOpen(false);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", esc); };
  }, [sortOpen]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", esc); };
  }, [menu]);

  const say = useCallback((msg: string, action?: Toast["action"]) => {
    window.clearTimeout(timer.current);
    setToast({ id: Date.now(), msg, action });
    timer.current = window.setTimeout(() => setToast(null), action ? 7000 : 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const done = items.filter((i) => i.done).length;
  const starred = items.filter((i) => i.starred).length;

  const shown = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const lo = from ? new Date(`${from}T00:00:00`).getTime() : -Infinity;
    const hi = to ? new Date(`${to}T23:59:59.999`).getTime() : Infinity;
    const list = items.filter((i) => {
      if (filter === "open" && i.done) return false;
      if (filter === "done" && !i.done) return false;
      if (filter === "starred" && !i.starred) return false;
      if (i.createdAt < lo || i.createdAt > hi) return false;
      if (!terms.length) return true;
      const hay = `${i.title} ${i.session.messages.map((m) => m.text).join(" ")}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    const by: Record<Sort, (a: HistoryItem, b: HistoryItem) => number> = {
      updated: (a, b) => b.updatedAt - a.updatedAt,
      newest: (a, b) => b.createdAt - a.createdAt,
      oldest: (a, b) => a.createdAt - b.createdAt,
      status: (a, b) => Number(a.done) - Number(b.done) || b.updatedAt - a.updatedAt,
    };
    return [...list].sort(by[sort]);
  }, [items, filter, sort, query, from, to]);

  const filtering = query.trim() !== "" || from !== "" || to !== "" || filter !== "all";
  const clearFilters = () => { setQuery(""); setFrom(""); setTo(""); setFilter("all"); setDateOpen(false); };

  const openBrief = (it: HistoryItem) => { saveCurrent(user, it.id, it.session); onWorkspace(); };
  const newBrief = () => { saveCurrent(user, null, null); onWorkspace(); };

  const remove = (it: HistoryItem) => {
    deleteHistory(user, it.id);
    say("Moved to Recently deleted", { label: "Undo", run: () => restoreHistory(user, it.id) });
  };
  const copy = (it: HistoryItem) => {
    duplicateHistory(user, it.id);
    say("Copy created. It is in your history.");
  };
  const commitRename = () => {
    if (editing) renameHistory(user, editing.id, editing.value);
    setEditing(null);
  };

  const sections: [Tab, string, JSX.Element, number?][] = [
    ["history", "History", <IconHistory key="h" />, items.length],
    ["trash", "Recently deleted", <IconTrash key="t" />, trash.length],
    ["settings", "Settings", <IconGear key="s" />],
  ];

  const chip = (id: Filter, label: string, n: number) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`rounded-full px-4 py-1.5 text-[14px] font-semibold transition-colors duration-200 ${
        filter === id ? "bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)]" : "hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
      }`}
    >
      {label} <span className={filter === id ? "text-[color:var(--br-on-ink)]/70" : "text-[color:var(--br-ink)]/50"}>{n}</span>
    </button>
  );

  return (
    <div className="br-canvas flex min-h-screen flex-col">
      <Navbar onHome={onHome}>
        <NavPills user={user} current="user" onBrief={onWorkspace} onUser={() => window.scrollTo({ top: 0, behavior: "smooth" })} />
      </Navbar>

      <main className="mx-auto w-full max-w-[1360px] flex-1 px-5 pb-20 pt-8 sm:px-8 sm:pt-10 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start lg:gap-8">
        {/* ---------- Left side: profile box and the account sections ---------- */}
        <aside className="lg:sticky lg:top-[84px]" aria-label="Account sections">
          <div className="flex items-center gap-3.5 rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-4">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[color:var(--br-ink)] text-[19px] font-bold uppercase text-[color:var(--br-on-ink)]" aria-hidden>
              {user.charAt(0)}
            </span>
            <div className="min-w-0">
              <p className="text-[12px] text-[color:var(--br-ink)]/60">Logged in as</p>
              <p className="truncate text-[16px] font-bold" title={user}>{user}</p>
            </div>
          </div>

          <nav className="mt-3 flex gap-1.5 overflow-x-auto rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-2 lg:flex-col lg:overflow-visible">
            {sections.map(([id, label, icon, n]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-current={tab === id ? "page" : undefined}
                className={`flex shrink-0 items-center gap-3 rounded-2xl px-4 py-2.5 text-left text-[14.5px] font-semibold transition-colors duration-150 ${
                  tab === id ? "bg-[rgba(157,127,234,0.16)] text-[color:var(--br-ink)]" : "text-[color:var(--br-ink)]/75 hover:bg-[rgba(var(--br-ink-rgb),0.05)]"
                }`}
              >
                {icon}
                <span className="flex-1 whitespace-nowrap">{label}</span>
                {n !== undefined && n > 0 && (
                  <span className="grid h-6 min-w-6 place-items-center rounded-full bg-[rgba(var(--br-ink-rgb),0.08)] px-1.5 text-[12px] font-bold">{n}</span>
                )}
              </button>
            ))}
            <div className="mx-3 my-1 hidden border-t border-[color:var(--br-line)] lg:block" />
            <button type="button" onClick={onSignOut} className="flex shrink-0 items-center gap-3 rounded-2xl px-4 py-2.5 text-left text-[14.5px] font-semibold text-[color:var(--br-amber)] transition-colors hover:bg-[rgba(185,116,27,0.1)]">
              <IconSignOut />
              <span className="whitespace-nowrap">Sign out</span>
            </button>
          </nav>
        </aside>

        <motion.div
          key={tab}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.slow, ease: EASE_SMOOTH }}
          className="mt-6 min-w-0 lg:mt-0"
        >
          {tab === "history" && (
<>
        {/* ---------- History box ---------- */}
        <section className={BOX} aria-labelledby="history-h">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="history-h" className="br-display text-[clamp(24px,3vw,32px)] font-bold">History</h2>
            <p className="text-[13.5px] text-[color:var(--br-ink)]/55">
              {filtering ? `${shown.length} of ${items.length}` : `${items.length} brief${items.length === 1 ? "" : "s"}`}
            </p>
          </div>

          {items.length > 0 && (
            <div className="mt-5 grid gap-3.5">
              <div className="relative">
                <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[color:var(--br-ink)]/45" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search client messages, client names or project names"
                  aria-label="Search history"
                  className={`${FIELD} pl-11 pr-10 [&::-webkit-search-cancel-button]:hidden`}
                />
                {query && (
                  <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-[color:var(--br-ink)]/55 hover:bg-[rgba(var(--br-ink-rgb),0.06)]">
                    <IconClose className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {chip("all", "All", items.length)}
                {chip("open", "In progress", items.length - done)}
                {chip("done", "Completed", done)}
                {chip("starred", "Favourites", starred)}

                {/* Sort by: order, plus a Date option that reveals the from / to pickers */}
                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setSortOpen((o) => !o)}
                    aria-haspopup="menu"
                    aria-expanded={sortOpen}
                    className={`flex items-center gap-2 rounded-full border px-4 py-1.5 text-[14px] font-semibold transition-colors duration-200 ${
                      sortOpen || from || to ? "border-[color:var(--br-orange)]" : "border-[color:var(--br-line)] hover:border-[rgba(var(--br-ink-rgb),0.3)]"
                    }`}
                  >
                    Sort by
                    <span className="max-w-[210px] truncate font-medium text-[color:var(--br-ink)]/60">
                      {from || to ? `Date ${from ? shortDate(from) : "…"} – ${to ? shortDate(to) : "…"}` : SORTS.find(([v]) => v === sort)?.[1]}
                    </span>
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={`transition-transform duration-300 ${sortOpen ? "rotate-180" : ""}`}><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                  <AnimatePresence>
                    {sortOpen && (
                      <motion.div
                        role="menu"
                        initial={{ opacity: 0, y: -6, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.98 }}
                        transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
                        style={{ transformOrigin: "top left" }}
                        className="absolute left-0 top-[calc(100%+8px)] z-30 w-[290px] overflow-hidden rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] py-1.5 shadow-[0_18px_40px_-16px_rgba(0,0,0,0.4)]"
                      >
                        {SORTS.map(([v, l]) => (
                          <button
                            key={v}
                            role="menuitemradio"
                            aria-checked={sort === v}
                            type="button"
                            onClick={() => { setSort(v); setDateOpen(false); setSortOpen(false); }}
                            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[14px] font-medium transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
                          >
                            {l}
                            {sort === v && !dateOpen && !from && !to && <span className="text-[color:var(--br-orange)]">&#10003;</span>}
                          </button>
                        ))}
                        <button
                          role="menuitem"
                          type="button"
                          aria-expanded={dateOpen}
                          onClick={() => setDateOpen((o) => !o)}
                          className="flex w-full items-center justify-between border-t border-[color:var(--br-line)] px-4 py-2.5 text-left text-[14px] font-medium transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
                        >
                          Date
                          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={`transition-transform duration-300 ${dateOpen || from || to ? "rotate-180" : ""}`}><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        </button>
                        <AnimatePresence initial={false}>
                          {(dateOpen || from || to) && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                              className="overflow-hidden"
                            >
                              <div className="grid gap-3 px-4 pb-3 pt-2">
                                <div>
                                  <label htmlFor="from" className="mb-1 block text-[12px] font-semibold text-[color:var(--br-ink)]/60">From</label>
                                  <input id="from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${FIELD} !py-2`} />
                                </div>
                                <div>
                                  <label htmlFor="to" className="mb-1 block text-[12px] font-semibold text-[color:var(--br-ink)]/60">To</label>
                                  <input id="to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${FIELD} !py-2`} />
                                </div>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <AnimatePresence initial={false}>
                  {filtering && (
                    <motion.button
                      key="clear"
                      type="button"
                      onClick={clearFilters}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -6 }}
                      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
                      className="rounded-full px-3 py-1.5 text-[14px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 hover:decoration-[color:var(--br-orange)]"
                    >
                      Clear filters
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
            </div>
          )}

          {items.length === 0 ? (
            <div className="py-10">
              <p className="max-w-[48ch] text-[16px] leading-relaxed text-[color:var(--br-ink)]/65">
                No briefs yet. Analyze a client message in the workspace and it is saved here, together with every follow-up reply.
              </p>
              <button type="button" onClick={newBrief} className={`${PILL_SOLID} mt-6 !px-6 !py-3 !text-[15px]`}>
                Open the workspace
              </button>
            </div>
          ) : shown.length === 0 ? (
            <p className="mt-6 border-t border-[color:var(--br-line)] pt-8 text-[15px] text-[color:var(--br-ink)]/60">
              {filter === "starred" && !query && !from && !to ? "No favourites yet. Tap the star on a brief to add it here." : "No briefs match your search or filters."}
            </p>
          ) : (
            <ul className="mt-5">
              <AnimatePresence initial={false}>
                {shown.map((it) => {
                  const original = it.session.messages.find((m) => m.kind === "original") ?? it.session.messages[0];
                  const followUps = it.session.messages.filter((m) => m !== original);
                  const expanded = !!open[it.id];
                  const timeOf = (id: string, isOriginal: boolean) => it.times?.[id] ?? (isOriginal ? it.createdAt : it.updatedAt);
                  const isEditing = editing?.id === it.id;
                  return (
                    <motion.li
                      key={it.id}
                      layout
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                      className="border-t border-[color:var(--br-line)] py-6"
                    >
                      <div className="flex items-start gap-4">
                        <Tick on={it.done} onClick={() => toggleDone(user, it.id)} label={it.done ? "Mark as not completed" : "Mark as completed"} />

                        <div className="min-w-0 flex-1">
                          {isEditing ? (
                            <input
                              autoFocus
                              value={editing.value}
                              onChange={(e) => setEditing({ id: it.id, value: e.target.value })}
                              onBlur={commitRename}
                              onKeyDown={(e) => { if (e.key === "Enter") commitRename(); if (e.key === "Escape") setEditing(null); }}
                              maxLength={120}
                              aria-label="Project name"
                              className={`${FIELD} !text-[16px] font-bold`}
                            />
                          ) : (
                            <p className={`text-[17px] font-bold leading-snug ${it.done ? "text-[color:var(--br-ink)]/45 line-through decoration-[color:var(--br-ink)]/30" : ""}`}>{it.title}</p>
                          )}
                          {it.done && <p className="mt-1 text-[13px] font-semibold text-[color:var(--br-green)]">Completed</p>}
                        </div>

                        {/* right-hand side of the box: star, rename, duplicate, export, delete */}
                        <div className="-mr-1.5 -mt-1 flex shrink-0 items-center">
                          <IconButton label={it.starred ? "Remove from favourites" : "Add to favourites"} tone="star" pressed={!!it.starred} onClick={() => toggleStar(user, it.id)}>
                            <IconStar on={!!it.starred} />
                          </IconButton>
                          <IconButton label="Rename" onClick={() => setEditing({ id: it.id, value: it.title })}><IconPencil /></IconButton>
                          <IconButton label="Duplicate" onClick={() => copy(it)}><IconCopy /></IconButton>
                          <div className="relative" onClick={(e) => e.stopPropagation()}>
                            <IconButton label="Export brief" expanded={menu === it.id} onClick={() => setMenu((m) => (m === it.id ? null : it.id))}><IconExport /></IconButton>
                            {menu === it.id && (
                              <div role="menu" className="absolute right-0 top-10 z-20 w-[190px] overflow-hidden rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] py-1 shadow-[0_14px_34px_-14px_rgba(0,0,0,0.35)]">
                                <button role="menuitem" type="button" className="block w-full px-4 py-2.5 text-left text-[14px] font-medium hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
                                  onClick={() => { setMenu(null); downloadPdf(it.title, briefMarkdown(it.session)); }}>
                                  Download as PDF
                                </button>
                                <button role="menuitem" type="button" className="block w-full px-4 py-2.5 text-left text-[14px] font-medium hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
                                  onClick={async () => { setMenu(null); say((await copyText(briefMarkdown(it.session))) ? "Brief copied as text" : "Could not copy. Your browser blocked it."); }}>
                                  Copy as text
                                </button>
                              </div>
                            )}
                          </div>
                          <IconButton label="Delete" tone="danger" onClick={() => remove(it)}><IconTrash /></IconButton>
                        </div>
                      </div>

                      <div className="mt-4 pl-11">
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                          <button type="button" onClick={() => openBrief(it)} className="text-[14.5px] font-semibold text-[color:var(--br-orange)] underline decoration-transparent decoration-2 underline-offset-[5px] transition-[text-decoration-color] duration-200 hover:decoration-[color:var(--br-orange)]">Open in workspace</button>
                          <button type="button" onClick={() => setOpen((o) => ({ ...o, [it.id]: !o[it.id] }))} aria-expanded={expanded} className="text-[14.5px] font-semibold text-[color:var(--br-violet-deep)] underline decoration-transparent decoration-2 underline-offset-[5px] transition-[text-decoration-color] duration-200 hover:decoration-[color:var(--br-violet-deep)]">
                            {expanded ? "Hide messages" : "Show messages"} <span className="font-medium opacity-60">({it.session.messages.length})</span>
                          </button>
                        </div>

                        <AnimatePresence initial={false}>
                          {expanded && (
                            <motion.ol
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: DUR.slow, ease: EASE_SMOOTH }}
                              className="overflow-hidden"
                            >
                              {original && (
                                <li className="mt-4">
                                  <MessageCard label="CLIENT MESSAGE" tone="var(--br-orange)" at={timeOf(original.id, true)} text={original.text} />
                                </li>
                              )}
                              {followUps.map((m, n) => (
                                <li key={m.id} className="mt-3">
                                  <MessageCard label={`FOLLOW-UP ${n + 1}`} tone="var(--br-violet-deep)" at={timeOf(m.id, false)} text={m.text} />
                                </li>
                              ))}
                            </motion.ol>
                          )}
                        </AnimatePresence>
                      </div>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          )}
        </section>

</>
          )}
          {tab === "trash" && (
<>
        {/* ---------- Recently deleted box ---------- */}
        <section className={BOX} aria-labelledby="trash-h">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="trash-h" className="br-display text-[clamp(24px,3vw,32px)] font-bold">Recently deleted</h2>
            {trash.length > 0 && (
              <button type="button" onClick={() => { purgeTrash(user); say("Recently deleted emptied"); }} className="text-[14px] font-semibold text-[color:var(--br-ink)]/65 underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 hover:text-[color:var(--br-amber)]">
                Empty recently deleted
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[13.5px] text-[color:var(--br-ink)]/60">Deleted briefs stay here for {TRASH_DAYS} days. Restore one to bring it back to History.</p>

          {trash.length === 0 ? (
            <p className="mt-5 text-[15px] text-[color:var(--br-ink)]/55">Nothing deleted.</p>
          ) : (
            <ul className="mt-4">
              <AnimatePresence initial={false}>
                {trash.map((it) => {
                  const left = Math.max(1, Math.ceil((it.deletedAt + TRASH_DAYS * 86_400_000 - Date.now()) / 86_400_000));
                  return (
                    <motion.li
                      key={it.id}
                      layout
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                      className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--br-line)] py-4"
                    >
                      <div className="min-w-0 flex-1 basis-[240px]">
                        <p className="truncate text-[16px] font-semibold">{it.title}</p>
                        <p className="mt-0.5 text-[13px] text-[color:var(--br-ink)]/55">Deleted {stamp(it.deletedAt)} &middot; {left} day{left === 1 ? "" : "s"} left</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => { restoreHistory(user, it.id); say("Brief restored to History"); }} className={`${PILL} flex items-center gap-2 !py-1.5`}>
                          <IconRestore className="h-4 w-4" /> Restore
                        </button>
                        <IconButton label="Delete forever" tone="danger" onClick={() => purgeTrash(user, it.id)}><IconTrash /></IconButton>
                      </div>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          )}
        </section>
</>
          )}
          {tab === "settings" && (
<>
        {/* ---------- Settings box ---------- */}
        <AccountSettings user={user} onUserChanged={onUserChanged} onAccountDeleted={onSignOut} notify={say} />
</>
          )}
        </motion.div>
      </main>

      <Toaster toast={toast} onClose={() => setToast(null)} />
      <Footer />
    </div>
  );
}
