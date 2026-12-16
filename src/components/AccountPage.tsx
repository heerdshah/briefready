import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { briefMarkdown } from "../engine/compose";
import { copyText, downloadPdf } from "../lib/exportBrief";
import { DUR, EASE_SMOOTH } from "../lib/motion";
import type { AuthSource, SignOutResult } from "../lib/auth";
import {
  duplicateBriefCloud,
  fetchHistoryAndTrashCloud,
  isTrashExpired,
  purgeTrashCloud,
  renameBriefCloud,
  restoreBriefCloud,
  setCurrentBriefCloud,
  softDeleteBriefCloud,
  toggleDoneCloud,
  toggleStarCloud,
} from "../lib/cloudStorage";
import {
  deleteHistory, duplicateHistory, listHistory, listTrash, onHistoryChange, purgeTrash, renameHistory, restoreHistory,
  saveCurrent, toggleDone, toggleStar, TRASH_DAYS, type HistoryItem, type TrashItem,
} from "../lib/storage";
import AccountSettings from "./account/AccountSettings";
import {
  BOX, FIELD, IconClose, IconCopy, IconExport, IconPencil, IconRestore, IconSearch, IconStar, IconTrash, IconButton, IconBell, IconGear, IconHistory, IconSignOut, IconTasks, ConfirmDialog, PILL, PILL_SOLID, Toaster, type Toast,
} from "./account/bits";
import TaskManager from "./tasks/TaskManager";
import { noticesFor, type Notice } from "../lib/deadlines";
import { classifyTaskDeadline, detectBrowserTimeZone, formatDeadlineInZone } from "../lib/reminderMath";
import {
  loadReminderData,
  saveReminderPreferences,
  syncAllRemindersIfCloud,
  toggleTaskComplete,
  type BriefTask,
  type ReminderPreferences,
  type TaskReminder,
} from "../lib/reminders";
import Footer from "./Footer";
import Navbar, { NavPills } from "./Navbar";

const stamp = (t: number) =>
  new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

type Filter = "all" | "open" | "done" | "starred";
type Tab = "history" | "tasks" | "trash" | "notifications" | "settings";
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

const BADGE: Record<Notice["kind"], { label: string; cls: string }> = {
  upcoming: { label: "Upcoming", cls: "bg-[rgba(242,100,48,0.14)] text-[#b4501f]" },
  urgent: { label: "Urgent", cls: "bg-[rgba(220,60,60,0.14)] text-[#c23a3a]" },
  overdue: { label: "Overdue", cls: "bg-[rgba(220,60,60,0.14)] text-[#c23a3a]" },
};

function NoticeCard({ n, onOpen, onDone }: { n: Notice; onOpen: () => void; onDone: () => void }) {
  const b = BADGE[n.kind];
  const heading =
    n.kind === "overdue" ? "Overdue task"
    : n.hoursLeft ? `Task due in ${n.hoursLeft} hour${n.hoursLeft === 1 ? "" : "s"}`
    : n.kind === "urgent" ? "Task due today"
    : "Task due tomorrow";
  const clientMessage = n.item.session.messages[0]?.text ?? n.item.title;
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-[16px] font-bold">{heading}</p>
        <span className={`shrink-0 rounded-full px-3 py-0.5 text-[12.5px] font-bold ${b.cls}`}>{b.label}</span>
      </div>
      <p className="mt-1.5 line-clamp-3 text-[15px] leading-relaxed text-[color:var(--br-ink)]/85">{clientMessage}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
        <button type="button" onClick={onOpen} className="text-[14.5px] font-semibold text-[color:var(--br-orange)] underline decoration-transparent decoration-2 underline-offset-[5px] transition-[text-decoration-color] duration-200 hover:decoration-[color:var(--br-orange)]">Open in workspace</button>
        <button type="button" onClick={onDone} className="text-[14.5px] font-semibold text-[color:var(--br-violet-deep)] underline decoration-transparent decoration-2 underline-offset-[5px] transition-[text-decoration-color] duration-200 hover:decoration-[color:var(--br-violet-deep)]">Mark as complete</button>
      </div>
    </div>
  );
}

/** Full-page user view: who is signed in, the history box, recently deleted, and settings. */
export default function AccountPage({
  user,
  authSource,
  onHome,
  onWorkspace,
  onSignOut,
  onAccountDeleted,
  onUserChanged,
}: {
  user: string;
  authSource: AuthSource;
  onHome: () => void;
  onWorkspace: () => void;
  onSignOut: () => Promise<SignOutResult> | void;
  onAccountDeleted: () => void;
  onUserChanged: (name: string) => void;
}) {
  const isCloud = authSource === "supabase";
  const [items, setItems] = useState<HistoryItem[]>(() => (isCloud ? [] : listHistory(user)));
  const [trash, setTrash] = useState<TrashItem[]>(() => (isCloud ? [] : listTrash(user)));
  const [cloudLoading, setCloudLoading] = useState<boolean>(() => isCloud);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<BriefTask[]>([]);
  const [remindersByTask, setRemindersByTask] = useState<Record<string, TaskReminder>>({});
  const [reminderPrefs, setReminderPrefs] = useState<ReminderPreferences>(() => ({
    emailRemindersEnabled: false,
    timezone: detectBrowserTimeZone(),
    defaultTiming: "auto",
    updatedAt: null,
  }));
  const [tasksLoading, setTasksLoading] = useState(true);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [reminderPreferenceSaving, setReminderPreferenceSaving] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [tab, setTab] = useState<Tab>("history");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("updated");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({}); // follow-ups stay hidden until "Show messages" is clicked
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [confirm, setConfirm] = useState<"empty" | "item" | "signout" | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);         // which brief's export menu is open
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const say = useCallback((msg: string, action?: Toast["action"]) => {
    window.clearTimeout(timer.current);
    setToast({ id: Date.now(), msg, action });
    timer.current = window.setTimeout(() => setToast(null), action ? 7000 : 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!isCloud) {
      setCloudLoading(false);
      setCloudError(null);
      const refresh = () => { setItems(listHistory(user)); setTrash(listTrash(user)); };
      refresh();
      return onHistoryChange(refresh);
    }

    let cancelled = false;
    setCloudLoading(true);
    setCloudError(null);
    fetchHistoryAndTrashCloud(user).then((res) => {
      if (cancelled) return;
      setCloudLoading(false);
      if (!res.ok) {
        setCloudError(res.error);
        return;
      }
      setItems(res.data.history);
      setTrash(res.data.trash);
      if (res.data.migrationError) say(res.data.migrationError);
    });
    return () => {
      cancelled = true;
    };
  }, [isCloud, say, user]);

  useEffect(() => {
    let cancelled = false;
    setTasksLoading(true);
    setTasksError(null);
    loadReminderData(user, authSource).then((res) => {
      if (cancelled) return;
      setTasksLoading(false);
      if (!res.ok) {
        setTasksError(res.error);
        return;
      }
      setTasks(res.data.tasks);
      setReminderPrefs(res.data.preferences);
      setRemindersByTask(res.data.remindersByTask);
    });
    return () => {
      cancelled = true;
    };
  }, [authSource, user]);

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

  const handleEmailReminderToggle = async () => {
    if (!isCloud || tasksLoading || tasksError || reminderPreferenceSaving) return;
    setReminderPreferenceSaving(true);
    const res = await saveReminderPreferences(user, authSource, {
      emailRemindersEnabled: !reminderPrefs.emailRemindersEnabled,
      timezone: reminderPrefs.timezone,
      defaultTiming: reminderPrefs.defaultTiming,
    });
    setReminderPreferenceSaving(false);
    if (!res.ok) {
      say(res.error);
      return;
    }
    setReminderPrefs(res.data.preferences);
    if (res.data.remindersByTask) setRemindersByTask(res.data.remindersByTask);
    say(
      res.data.warning
        ?? `Email deadline reminders turned ${res.data.preferences.emailRemindersEnabled ? "on" : "off"}.`,
    );
  };

  const openBrief = async (it: HistoryItem) => {
    if (!isCloud) { saveCurrent(user, it.id, it.session); onWorkspace(); return; }
    if (navigating) return;
    setNavigating(true);
    const res = await setCurrentBriefCloud(user, it.id, it.session);
    setNavigating(false);
    if (!res.ok) { say(res.error); return; }
    onWorkspace();
  };
  const newBrief = async () => {
    if (!isCloud) { saveCurrent(user, null, null); onWorkspace(); return; }
    if (navigating) return;
    setNavigating(true);
    const res = await setCurrentBriefCloud(user, null, null);
    setNavigating(false);
    if (!res.ok) { say(res.error); return; }
    onWorkspace();
  };

  const handleToggleDone = async (id: string, doneMessage?: string) => {
    if (!isCloud) {
      toggleDone(user, id);
      if (doneMessage) say(doneMessage);
      return;
    }
    const target = items.find((i) => i.id === id);
    if (!target) return;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, done: !target.done } : i)));
    const res = await toggleDoneCloud(id, !target.done);
    if (!res.ok) {
      setItems((prev) => prev.map((i) => (i.id === id ? target : i)));
      say(res.error);
      return;
    }
    setItems((prev) => prev.map((i) => (i.id === id ? res.data : i)));
    if (doneMessage) say(doneMessage);
    if (!res.data.done) void syncAllRemindersIfCloud(authSource);
  };

  const handleToggleStar = async (id: string) => {
    if (!isCloud) { toggleStar(user, id); return; }
    const target = items.find((i) => i.id === id);
    if (!target) return;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, starred: !target.starred } : i)));
    const res = await toggleStarCloud(id, !target.starred);
    if (!res.ok) {
      setItems((prev) => prev.map((i) => (i.id === id ? target : i)));
      say(res.error);
      return;
    }
    setItems((prev) => prev.map((i) => (i.id === id ? res.data : i)));
  };

  const handleRestore = async (id: string) => {
    const target = trash.find((i) => i.id === id);
    if (target && isTrashExpired(target.deletedAt)) {
      say("This brief has passed the 30-day retention period and can no longer be restored.");
      return;
    }
    if (!isCloud) {
      restoreHistory(user, id);
      say("Brief restored to History");
      return;
    }
    const res = await restoreBriefCloud(id);
    if (!res.ok) {
      say(res.error);
      return;
    }
    setTrash((prev) => prev.filter((i) => i.id !== id));
    setItems((prev) => [res.data, ...prev.filter((i) => i.id !== id)]);
    say("Brief restored to History");
    void syncAllRemindersIfCloud(authSource).then(() =>
      loadReminderData(user, authSource).then((r) => {
        if (r.ok) {
          setTasks(r.data.tasks);
          setRemindersByTask(r.data.remindersByTask);
        }
      }),
    );
  };

  const handlePurge = async (id?: string) => {
    if (!isCloud) {
      purgeTrash(user, id);
      say(id ? "Brief permanently deleted" : "Recently deleted cleared");
      return;
    }
    const res = await purgeTrashCloud(id);
    if (!res.ok) {
      say(res.error);
      return;
    }
    setTrash((prev) => (id ? prev.filter((i) => i.id !== id) : []));
    say(id ? "Brief permanently deleted" : "Recently deleted cleared");
  };

  const remove = async (it: HistoryItem) => {
    if (!isCloud) {
      deleteHistory(user, it.id);
      say("Moved to Recently deleted", { label: "Undo", run: () => restoreHistory(user, it.id) });
      return;
    }
    const res = await softDeleteBriefCloud(it.id);
    if (!res.ok) {
      say(res.error);
      return;
    }
    setItems((prev) => prev.filter((i) => i.id !== it.id));
    setTrash((prev) => [res.data, ...prev.filter((i) => i.id !== it.id)]);
    say("Moved to Recently deleted", { label: "Undo", run: () => void handleRestore(it.id) });
  };
  const copy = async (it: HistoryItem) => {
    if (!isCloud) {
      duplicateHistory(user, it.id);
      say("Copy created. It is in your history.");
      return;
    }
    const res = await duplicateBriefCloud(it);
    if (!res.ok) {
      say(res.error);
      return;
    }
    setItems((prev) => [res.data, ...prev]);
    say("Copy created. It is in your history.");
  };
  const commitRename = async () => {
    if (!editing) return;
    if (!isCloud) {
      renameHistory(user, editing.id, editing.value);
      setEditing(null);
      return;
    }
    const { id, value } = editing;
    setEditing(null);
    const title = value.trim().slice(0, 120);
    if (!title) return;
    const prevItem = items.find((i) => i.id === id);
    if (prevItem && prevItem.title === title && prevItem.renamed) return;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, title, renamed: true } : i)));
    const res = await renameBriefCloud(id, title);
    if (!res.ok) {
      if (prevItem) setItems((prev) => prev.map((i) => (i.id === id ? prevItem : i)));
      say(res.error);
      return;
    }
    setItems((prev) => prev.map((i) => (i.id === id ? res.data : i)));
  };

  const notices = useMemo(() => noticesFor(items), [items]);
  const urgentTasks = useMemo(
    () =>
      tasks.filter((t) => {
        const u = classifyTaskDeadline(t);
        return u === "overdue" || u === "due_soon";
      }),
    [tasks],
  );
  const openTasksCount = useMemo(() => tasks.filter((t) => !t.completedAt).length, [tasks]);

  const sections: [Tab, string, JSX.Element, number?][] = [
    ["history", "History", <IconHistory key="h" />, items.length],
    ["tasks", "Tasks", <IconTasks key="tk" />, openTasksCount],
    ["trash", "Recently deleted", <IconTrash key="t" />, trash.length],
    ["notifications", "Notifications", <IconBell key="n" />, notices.length + urgentTasks.length],
    ["settings", "Settings", <IconGear key="s" />],
  ];

  const chip = (id: Filter, label: string, n: number) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`rounded-full px-4 py-1.5 text-[14px] font-semibold transition-colors duration-200 max-sm:border max-sm:border-[color:var(--br-line)] max-sm:py-2 max-sm:text-center ${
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
          <div className="flex items-center gap-3.5 rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-3 sm:p-4">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[color:var(--br-ink)] text-[18px] font-bold uppercase text-[color:var(--br-on-ink)] sm:h-12 sm:w-12 sm:text-[19px]" aria-hidden>
              {user.charAt(0)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[12px] text-[color:var(--br-ink)]/60">Logged in as</p>
              <p className="truncate text-[16px] font-bold" title={user}>{user}</p>
            </div>
            <button type="button" onClick={() => setConfirm("signout")} className="flex shrink-0 items-center gap-2 rounded-full px-3 py-2 text-[13.5px] font-semibold text-[color:var(--br-amber)] transition-colors active:bg-[rgba(185,116,27,0.1)] lg:hidden">
              <IconSignOut />
              Sign out
            </button>
          </div>

          <nav className="mt-3 grid grid-cols-2 gap-1 rounded-3xl sm:grid-cols-5 border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-1.5 sm:p-2 lg:flex lg:flex-col lg:gap-1.5">
            {sections.map(([id, label, icon, n]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                aria-current={tab === id ? "page" : undefined}
                className={`relative flex shrink-0 flex-col items-center gap-1 rounded-2xl px-1.5 py-2.5 text-center text-[12.5px] font-semibold leading-tight transition-colors duration-150 lg:flex-row lg:gap-3 lg:px-4 lg:text-left lg:text-[14.5px] ${
                  tab === id ? "bg-[rgba(157,127,234,0.16)] text-[color:var(--br-ink)]" : "text-[color:var(--br-ink)]/75 hover:bg-[rgba(var(--br-ink-rgb),0.05)]"
                }`}
              >
                {icon}
                <span className="lg:flex-1 lg:whitespace-nowrap">{label}</span>
                {n !== undefined && n > 0 && (
                  <span className="absolute right-1.5 top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-[rgba(var(--br-ink-rgb),0.08)] px-1 text-[11px] font-bold lg:static lg:h-6 lg:min-w-6 lg:px-1.5 lg:text-[12px]">{n}</span>
                )}
              </button>
            ))}
            <div className="mx-3 my-1 hidden border-t border-[color:var(--br-line)] lg:block" />
            <button type="button" onClick={() => setConfirm("signout")} className="hidden shrink-0 items-center gap-3 rounded-2xl px-4 py-2.5 text-left text-[14.5px] font-semibold text-[color:var(--br-amber)] transition-colors hover:bg-[rgba(185,116,27,0.1)] lg:flex">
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
                  placeholder="Search client messages or project names"
                  aria-label="Search history"
                  className={`${FIELD} pl-11 pr-10 [&::-webkit-search-cancel-button]:hidden`}
                />
                {query && (
                  <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-[color:var(--br-ink)]/55 hover:bg-[rgba(var(--br-ink-rgb),0.06)]">
                    <IconClose className="h-4 w-4" />
                  </button>
                )}
              </div>

              {/* Phones: one tidy button (three lines) that opens the filters. Larger screens show the row as before. */}
              <button
                type="button"
                onClick={() => setFiltersOpen((o) => !o)}
                aria-expanded={filtersOpen}
                className={`flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition-colors duration-200 sm:hidden ${
                  filtersOpen || filtering ? "border-[color:var(--br-orange)]" : "border-[color:var(--br-line)]"
                }`}
              >
                <span className="flex items-center gap-3 text-[14.5px] font-semibold">
                  <svg width="18" height="14" viewBox="0 0 18 14" fill="none" aria-hidden><path d="M1 1.5h16M1 7h16M1 12.5h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                  Filter and sort
                </span>
                <span className="flex min-w-0 items-center gap-2 text-[13px] text-[color:var(--br-ink)]/60">
                  <span className="truncate">{filtering ? "Filters on" : "All briefs"}</span>
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={`shrink-0 transition-transform duration-300 ${filtersOpen ? "rotate-180" : ""}`}><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
              </button>
              <div className={`grid transition-[grid-template-rows,opacity,visibility] duration-300 ease-out max-sm:-mt-1.5 ${filtersOpen ? "grid-rows-[1fr] opacity-100" : "max-sm:invisible max-sm:grid-rows-[0fr] max-sm:opacity-0"}`}>
              <div className="min-h-0 max-sm:overflow-hidden">
              <div className="grid grid-cols-2 items-center gap-1.5 sm:flex sm:flex-wrap max-sm:pb-1 max-sm:pt-1">
                {chip("all", "All", items.length)}
                {chip("open", "In progress", items.length - done)}
                {chip("done", "Completed", done)}
                {chip("starred", "Favourites", starred)}

                {/* Sort by: order, plus a Date option that reveals the from / to pickers */}
                <div className="relative max-sm:col-span-2" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setSortOpen((o) => !o)}
                    aria-haspopup="menu"
                    aria-expanded={sortOpen}
                    className={`flex items-center gap-2 rounded-full border px-4 py-1.5 text-[14px] font-semibold transition-colors duration-200 max-sm:w-full max-sm:justify-between ${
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
                        className="absolute left-0 top-[calc(100%+8px)] z-30 w-[290px] overflow-hidden max-sm:static max-sm:mt-2 max-sm:w-full rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] py-1.5 shadow-[0_18px_40px_-16px_rgba(0,0,0,0.4)]"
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
                      className="rounded-full px-3 py-1.5 text-[14px] font-semibold underline decoration-[color:var(--br-line)] max-sm:col-span-2 decoration-2 underline-offset-4 hover:decoration-[color:var(--br-orange)]"
                    >
                      Clear filters
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
              </div>
              </div>
            </div>
          )}

          {items.length === 0 ? (
            cloudLoading ? (
              <p className="py-10 text-[15px] text-[color:var(--br-ink)]/60">Loading your saved briefs...</p>
            ) : cloudError ? (
              <p className="py-10 text-[15px] text-[color:var(--br-amber)]">{cloudError}</p>
            ) : (
              <div className="py-10">
                <p className="max-w-[48ch] text-[16px] leading-relaxed text-[color:var(--br-ink)]/65">
                  No briefs yet. Analyze a client message in the workspace and it is saved here, together with every follow-up reply.
                </p>
                <button type="button" onClick={newBrief} className={`${PILL_SOLID} mt-6 !px-6 !py-3 !text-[15px]`}>
                  Open the workspace
                </button>
              </div>
            )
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
                      <div className="flex flex-wrap items-start gap-x-4 gap-y-1 sm:flex-nowrap">
                        <Tick on={it.done} onClick={() => void handleToggleDone(it.id)} label={it.done ? "Mark as not completed" : "Mark as completed"} />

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
                        <div className="order-last flex w-full items-center pl-[34px] sm:order-none sm:-mr-1.5 sm:-mt-1 sm:w-auto sm:shrink-0 sm:pl-0">
                          <IconButton label={it.starred ? "Remove from favourites" : "Add to favourites"} tone="star" pressed={!!it.starred} onClick={() => void handleToggleStar(it.id)}>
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
          {tab === "tasks" && (
<>
        {/* ---------- Tasks & Deadlines box ---------- */}
        <section className={BOX} aria-labelledby="tasks-h">
          <h2 id="tasks-h" className="br-display text-[clamp(24px,3vw,32px)] font-bold">Tasks &amp; deadlines</h2>
          <p className="mt-1.5 mb-5 text-[13.5px] text-[color:var(--br-ink)]/60">Create tasks tied to any brief, configure deadlines in your timezone, and track automated reminder emails.</p>

          <TaskManager
            user={user}
            authSource={authSource}
            tasks={tasks}
            preferences={reminderPrefs}
            remindersByTask={remindersByTask}
            projects={items.map((i) => ({ id: i.id, title: i.title }))}
            loading={tasksLoading}
            error={tasksError}
            onTasksChange={setTasks}
            onRemindersChange={setRemindersByTask}
            onOpenProject={(pid) => {
              const hit = items.find((i) => i.id === pid);
              if (hit) void openBrief(hit);
            }}
            onOpenSettings={() => setTab("settings")}
            notify={say}
          />
        </section>
</>
          )}
          {tab === "trash" && (
<>
        {/* ---------- Recently deleted box ---------- */}
        <section className={BOX} aria-labelledby="trash-h">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="trash-h" className="br-display min-w-0 text-[clamp(24px,3vw,32px)] font-bold">Recently deleted</h2>
            {trash.length > 0 && (
              <button type="button" onClick={() => setConfirm("empty")} className="shrink-0 whitespace-nowrap text-[14px] font-semibold text-[color:var(--br-ink)]/65 underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 hover:text-[color:var(--br-amber)]">
                Clear all
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[13.5px] text-[color:var(--br-ink)]/60">Deleted briefs stay here for {TRASH_DAYS} days. Restore one to bring it back to History.</p>

          {trash.length === 0 ? (
            cloudLoading ? (
              <p className="mt-5 text-[15px] text-[color:var(--br-ink)]/55">Loading recently deleted briefs...</p>
            ) : cloudError ? (
              <p className="mt-5 text-[15px] text-[color:var(--br-amber)]">{cloudError}</p>
            ) : (
              <p className="mt-5 text-[15px] text-[color:var(--br-ink)]/55">Nothing deleted.</p>
            )
          ) : (
            <ul className="mt-4">
              <AnimatePresence initial={false}>
                {trash.map((it) => {
                  const expired = isTrashExpired(it.deletedAt);
                  const left = expired ? 0 : Math.max(1, Math.ceil((it.deletedAt + TRASH_DAYS * 86_400_000 - Date.now()) / 86_400_000));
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
                        <p className="mt-0.5 text-[13px] text-[color:var(--br-ink)]/55">
                          Deleted {stamp(it.deletedAt)} &middot;{" "}
                          {expired ? "Retention expired (scheduled for permanent removal)" : `${left} day${left === 1 ? "" : "s"} left`}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {!expired && (
                          <button type="button" onClick={() => void handleRestore(it.id)} className={`${PILL} flex items-center gap-2 !py-1.5`}>
                            <IconRestore className="h-4 w-4" /> Restore
                          </button>
                        )}
                        <IconButton label="Delete forever" tone="danger" onClick={() => { setDeleteId(it.id); setConfirm("item"); }}><IconTrash /></IconButton>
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
          {tab === "notifications" && (
<>
        {/* ---------- Notifications box ---------- */}
        <section className={BOX} aria-labelledby="notif-h">
          <h2 id="notif-h" className="br-display text-[clamp(24px,3vw,32px)] font-bold">Notifications</h2>
          <p className="mt-1.5 text-[13.5px] text-[color:var(--br-ink)]/60">Overdue or upcoming tasks and briefs due within a day. Completed items are left out.</p>

          <div className="mt-5 flex items-center justify-between gap-4 rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/50 px-4 py-3.5">
            <div className="min-w-0">
              <p id="email-reminders-label" className="text-[15px] font-semibold">Email deadline reminders</p>
              <p id="email-reminders-hint" className="mt-0.5 text-[13.5px] text-[color:var(--br-ink)]/60">
                Get an email before deadlines for your saved tasks. You can turn this off anytime.
              </p>
              {tasksLoading && (
                <p role="status" className="mt-1 text-[12.5px] text-[color:var(--br-ink)]/55">Loading preference…</p>
              )}
              {reminderPreferenceSaving && (
                <p role="status" className="mt-1 text-[12.5px] text-[color:var(--br-ink)]/55">Saving preference…</p>
              )}
              {tasksError && (
                <p role="alert" className="mt-1 text-[12.5px] text-[#b4501f]">{tasksError}</p>
              )}
              {!isCloud && (
                <p className="mt-1 text-[12.5px] text-[color:var(--br-ink)]/55">Sign in to a cloud account to receive email reminders.</p>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={reminderPrefs.emailRemindersEnabled}
              aria-labelledby="email-reminders-label"
              aria-describedby="email-reminders-hint"
              disabled={!isCloud || tasksLoading || !!tasksError || reminderPreferenceSaving}
              onClick={() => void handleEmailReminderToggle()}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)] disabled:cursor-not-allowed disabled:opacity-50 ${
                reminderPrefs.emailRemindersEnabled ? "bg-[#f26430]" : "bg-[rgba(var(--br-ink-rgb),0.2)]"
              }`}
            >
              <span className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-300 ease-out ${reminderPrefs.emailRemindersEnabled ? "translate-x-5" : "translate-x-0"}`} />
            </button>
          </div>

          {notices.length === 0 && urgentTasks.length === 0 ? (
            <p className="mt-5 text-[15px] text-[color:var(--br-ink)]/55">Nothing needs attention right now.</p>
          ) : (
            <div className="mt-4 space-y-6">
              {urgentTasks.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-[12px] font-bold tracking-[0.12em] text-[color:var(--br-ink)]/55">TASK DEADLINES</p>
                    <button type="button" onClick={() => setTab("tasks")} className="text-[13px] font-semibold text-[color:var(--br-orange)] underline underline-offset-4">
                      Manage tasks
                    </button>
                  </div>
                  <ul>
                    <AnimatePresence initial={false}>
                      {urgentTasks.map((t) => {
                        const urgency = classifyTaskDeadline(t);
                        const tz = t.timezone || reminderPrefs.timezone;
                        const brief = items.find((i) => i.id === t.projectId);
                        return (
                          <motion.li
                            key={`task-notice-${t.id}`}
                            layout
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                            className="border-t border-[color:var(--br-line)] py-4"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <p className="min-w-0 text-[16px] font-bold">{t.title}</p>
                              <span className={`shrink-0 rounded-full px-3 py-0.5 text-[12.5px] font-bold ${urgency === "overdue" ? BADGE.overdue.cls : BADGE.urgent.cls}`}>
                                {urgency === "overdue" ? "Overdue" : "Due soon"}
                              </span>
                            </div>
                            <p className="mt-1 text-[14px] text-[color:var(--br-ink)]/70">
                              Due {formatDeadlineInZone(t.deadlineAt, tz)} ({tz})
                              {brief ? ` · ${brief.title}` : ""}
                            </p>
                            <div className="mt-2.5 flex flex-wrap items-center gap-x-6 gap-y-2">
                              {brief && (
                                <button type="button" onClick={() => openBrief(brief)} className="text-[14.5px] font-semibold text-[color:var(--br-orange)] underline decoration-transparent decoration-2 underline-offset-[5px] hover:decoration-[color:var(--br-orange)]">
                                  Open in workspace
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await toggleTaskComplete(user, authSource, t.id, true);
                                  if (!res.ok) { say(res.error); return; }
                                  setTasks((prev) => prev.map((x) => (x.id === t.id ? res.data.task : x)));
                                  if (res.data.reminder) {
                                    const rem = res.data.reminder;
                                    setRemindersByTask((prev) => ({ ...prev, [rem.taskId]: rem }));
                                  }
                                  say("Task marked as complete");
                                }}
                                className="text-[14.5px] font-semibold text-[color:var(--br-violet-deep)] underline decoration-transparent decoration-2 underline-offset-[5px] hover:decoration-[color:var(--br-violet-deep)]"
                              >
                                Mark as complete
                              </button>
                            </div>
                          </motion.li>
                        );
                      })}
                    </AnimatePresence>
                  </ul>
                </div>
              )}

              {notices.length > 0 && (
                <div>
                  {urgentTasks.length > 0 && (
                    <p className="mb-2 text-[12px] font-bold tracking-[0.12em] text-[color:var(--br-ink)]/55">BRIEF DEADLINES</p>
                  )}
                  <ul>
                    <AnimatePresence initial={false}>
                      {notices.map((n) => (
                        <motion.li
                          key={n.id}
                          layout
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                          className="border-t border-[color:var(--br-line)] py-5"
                        >
                          <NoticeCard n={n} onOpen={() => openBrief(n.item)} onDone={() => void handleToggleDone(n.id, "Marked as complete")} />
                        </motion.li>
                      ))}
                    </AnimatePresence>
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
</>
          )}
          {tab === "settings" && (
<>
        {/* ---------- Settings box ---------- */}
        <AccountSettings
          user={user}
          authSource={authSource}
          reminderPrefs={reminderPrefs}
          onReminderPrefsChange={(nextPrefs, updatedReminders) => {
            setReminderPrefs(nextPrefs);
            if (updatedReminders) setRemindersByTask(updatedReminders);
          }}
          onUserChanged={onUserChanged}
          onAccountDeleted={onAccountDeleted}
          notify={say}
        />
</>
          )}
        </motion.div>
      </main>

      <ConfirmDialog
        open={confirm === "empty"}
        title="Delete everything here?"
        body="All briefs in Recently Deleted will be permanently deleted. This action cannot be undone."
        confirmLabel="Yes, delete all"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); void handlePurge(); }}
      />
      <ConfirmDialog
        open={confirm === "item"}
        title="Delete this?"
        body="This brief will be permanently deleted. This action cannot be undone."
        confirmLabel="Yes, delete"
        onCancel={() => { setConfirm(null); setDeleteId(null); }}
        onConfirm={() => {
          if (!deleteId) return;
          const id = deleteId;
          setConfirm(null);
          setDeleteId(null);
          void handlePurge(id);
        }}
      />
      <ConfirmDialog
        open={confirm === "signout"}
        title="Sign out?"
        body="Are you sure you want to sign out? You will need to sign in again to see your briefs."
        confirmLabel="Yes, sign out"
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setConfirm(null);
          const res = await onSignOut();
          if (res && !res.ok) say(res.error);
        }}
      />
      <Toaster toast={toast} onClose={() => setToast(null)} />
      <Footer />
    </div>
  );
}
