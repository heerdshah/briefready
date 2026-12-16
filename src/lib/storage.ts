import type { Session } from "../engine/types";

/** Everything is stored per account, so two people on one browser never see each other's briefs. */
export interface HistoryItem {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  done: boolean;
  /** ISO timestamp recorded when marked completed in History; null when undone or unrecorded. */
  completedAt?: string | null;
  session: Session;
  /** When each message (client message or follow-up) was saved. */
  times?: Record<string, number>;
  /** Marked as a favourite on the user page. */
  starred?: boolean;
  /** The freelancer gave this brief their own name, so it is no longer re-derived from the client message. */
  renamed?: boolean;
}

/** A brief that was deleted from History. It stays restorable for TRASH_DAYS days. */
export interface TrashItem extends HistoryItem { deletedAt: number }
export const TRASH_DAYS = 30;

const key = (user: string, name: string) => `briefready:${name}:v2:${user.toLowerCase()}`;
const MAX_HISTORY = 100;
const EVENT = "briefready:history";

const notify = () => { try { window.dispatchEvent(new Event(EVENT)); } catch { /* no window */ } };
export const onHistoryChange = (fn: () => void) => {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
};

export const newId = () => `b_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/* ---------- the brief currently open in the workspace ---------- */
export const loadCurrent = (user: string): { id: string; session: Session } | null => {
  try { const r = localStorage.getItem(key(user, "current")); return r ? (JSON.parse(r) as { id: string; session: Session }) : null; } catch { return null; }
};
export const saveCurrent = (user: string, id: string | null, session: Session | null) => {
  try {
    if (id && session) localStorage.setItem(key(user, "current"), JSON.stringify({ id, session }));
    else localStorage.removeItem(key(user, "current"));
  } catch { /* storage unavailable */ }
};

/* ---------- history ---------- */
const read = (user: string): HistoryItem[] => {
  try { const r = localStorage.getItem(key(user, "history")); return r ? (JSON.parse(r) as HistoryItem[]) : []; } catch { return []; }
};
const write = (user: string, items: HistoryItem[]) => {
  try { localStorage.setItem(key(user, "history"), JSON.stringify(items.slice(0, MAX_HISTORY))); notify(); } catch { /* storage full or unavailable */ }
};

export const listHistory = (user: string): HistoryItem[] => read(user).sort((a, b) => b.updatedAt - a.updatedAt);

export const titleOf = (s: Session): string => {
  const first = s.messages.find((m) => m.kind === "original") ?? s.messages[0];
  const t = (first?.text ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > 70 ? `${t.slice(0, 70).trimEnd()}…` : t) : "Untitled brief";
};

export function upsertHistory(user: string, id: string, session: Session, at: number = Date.now()) {
  if (!session.messages.length) return;
  const items = read(user);
  const i = items.findIndex((x) => x.id === id);
  if (i >= 0) {
    const it = items[i];
    if (JSON.stringify(it.session) === JSON.stringify(session)) return; // nothing changed, keep its place in the list
    const times = { ...(it.times ?? {}) };
    for (const m of session.messages) {
      if (times[m.id] === undefined) times[m.id] = it.session.messages.some((x) => x.id === m.id) ? it.createdAt : at;
    }
    items[i] = {
      ...it,
      completedAt: it.done ? (it.completedAt ?? null) : null,
      title: it.renamed ? it.title : titleOf(session),
      session,
      times,
      updatedAt: at,
    };
  } else {
    const times: Record<string, number> = {};
    session.messages.forEach((m) => { times[m.id] = at; });
    items.push({ id, title: titleOf(session), createdAt: at, updatedAt: at, done: false, completedAt: null, session, times });
  }
  write(user, items);
}

export function toggleDone(user: string, id: string, now: number = Date.now()) {
  const items = read(user);
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const nextDone = !it.done;
  it.done = nextDone;
  it.completedAt = nextDone ? new Date(now).toISOString() : null;
  write(user, items);
}

/* ---------- recently deleted (restorable) ---------- */
const readTrash = (user: string): TrashItem[] => {
  try {
    const r = localStorage.getItem(key(user, "trash"));
    const all = r ? (JSON.parse(r) as TrashItem[]) : [];
    const cutoff = Date.now() - TRASH_DAYS * 86_400_000;
    return all.filter((x) => x.deletedAt > cutoff); // hide expired entries from local UI and restore
  } catch { return []; }
};
const writeTrash = (user: string, items: TrashItem[]) => {
  try { localStorage.setItem(key(user, "trash"), JSON.stringify(items)); notify(); } catch { /* storage full or unavailable */ }
};
export const listTrash = (user: string): TrashItem[] => readTrash(user).sort((a, b) => b.deletedAt - a.deletedAt);

/** Moves a brief to Recently deleted (it can be restored). */
export function deleteHistory(user: string, id: string) {
  const items = read(user);
  const it = items.find((x) => x.id === id);
  if (it) writeTrash(user, [{ ...it, deletedAt: Date.now() }, ...readTrash(user).filter((x) => x.id !== id)]);
  write(user, items.filter((x) => x.id !== id));
  if (loadCurrent(user)?.id === id) saveCurrent(user, null, null); // never reopen a deleted brief in the workspace
}

export function restoreHistory(user: string, id: string) {
  const trash = readTrash(user);
  const it = trash.find((x) => x.id === id);
  if (!it) return;
  const { deletedAt: _gone, ...brief } = it;
  void _gone;
  write(user, [...read(user).filter((x) => x.id !== id), brief]);
  writeTrash(user, trash.filter((x) => x.id !== id));
}

export function purgeTrash(user: string, id?: string) {
  writeTrash(user, id ? readTrash(user).filter((x) => x.id !== id) : []);
}

/* ---------- per-brief actions on the user page ---------- */
export function toggleStar(user: string, id: string) {
  const items = read(user);
  const it = items.find((x) => x.id === id);
  if (!it) return;
  it.starred = !it.starred;
  write(user, items); // starring does not count as an edit, so updatedAt stays put
}

export function renameHistory(user: string, id: string, title: string) {
  const items = read(user);
  const it = items.find((x) => x.id === id);
  const t = title.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!it || !t) return;
  it.title = t;
  it.renamed = true;
  write(user, items);
}

/** Copies a brief (client message, follow-ups and analysis) as a fresh in-progress brief. */
export function duplicateHistory(user: string, id: string): string | null {
  const items = read(user);
  const it = items.find((x) => x.id === id);
  if (!it) return null;
  const now = Date.now();
  const nid = newId();
  const times: Record<string, number> = {};
  it.session.messages.forEach((m) => { times[m.id] = now; });
  items.push({
    ...JSON.parse(JSON.stringify(it)) as HistoryItem,
    id: nid,
    title: `Copy of ${it.title}`.slice(0, 120),
    renamed: true,
    createdAt: now,
    updatedAt: now,
    done: false,
    completedAt: null,
    starred: false,
    times,
  });
  write(user, items);
  return nid;
}

/* ---------- account-level data moves ---------- */
const NAMES = ["current", "history", "trash"];

/** Checks whether a username key already holds non-empty brief data in localStorage. */
export function hasUserData(user: string): boolean {
  try {
    const cur = localStorage.getItem(key(user, "current"));
    if (cur && cur !== "null") return true;
    const hist = localStorage.getItem(key(user, "history"));
    if (hist && JSON.parse(hist).length > 0) return true;
    const trash = localStorage.getItem(key(user, "trash"));
    if (trash && JSON.parse(trash).length > 0) return true;
  } catch { /* storage unavailable or malformed */ }
  return false;
}

/** When a username changes, every saved brief moves with it safely without overwriting another user's data. */
export function moveUserData(from: string, to: string): boolean {
  if (from.toLowerCase() === to.toLowerCase()) return true;
  if (hasUserData(to)) return false;
  const moved: string[] = [];
  try {
    for (const n of NAMES) {
      const v = localStorage.getItem(key(from, n));
      if (v !== null) {
        localStorage.setItem(key(to, n), v);
        moved.push(n);
      }
    }
    for (const n of moved) {
      localStorage.removeItem(key(from, n));
    }
    notify();
    return true;
  } catch {
    for (const n of moved) {
      try { localStorage.removeItem(key(to, n)); } catch { /* ignore rollback error */ }
    }
    return false;
  }
}

/** Removes every brief of an account (used when the account is deleted). */
export function clearUserData(user: string) {
  try { for (const n of NAMES) localStorage.removeItem(key(user, n)); } catch { /* storage unavailable */ }
  notify();
}
