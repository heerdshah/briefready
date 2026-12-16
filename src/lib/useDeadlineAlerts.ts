import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../engine/types";
import type { AuthSource } from "./auth";
import { fetchHistoryAndTrashCloud } from "./cloudStorage";
import { noticesFor, type Notice } from "./deadlines";
import { listHistory, onHistoryChange, titleOf, type HistoryItem } from "./storage";

const TICK_MS = 30_000;          // re-check deadlines against the clock (no network)
const CLOUD_REFRESH_MS = 300_000; // re-read saved briefs from the cloud
const MAX_SHOWN = 3;

const seenKey = (user: string) => `briefready:seen-notices:v1:${user.toLowerCase()}`;
const readSeen = (user: string): Record<string, 1> => {
  try { return JSON.parse(localStorage.getItem(seenKey(user)) ?? "{}") as Record<string, 1>; } catch { return {}; }
};
const writeSeen = (user: string, seen: Record<string, 1>) => {
  try {
    const keys = Object.keys(seen);
    const trimmed = keys.length > 300 ? Object.fromEntries(keys.slice(-300).map((k) => [k, 1])) : seen;
    localStorage.setItem(seenKey(user), JSON.stringify(trimmed));
  } catch { /* storage unavailable */ }
};

/**
 * Keeps the list of deadline notices current and surfaces each new one once as a small pop-up.
 * - `items`: pass the page's own brief list to reuse it (no extra loading).
 * - `current`: the brief open in the workspace, so a deadline added to it is noticed straight away.
 * A notice is "new" when its brief reaches a new state (upcoming, urgent, overdue) that was not shown before.
 */
export function useDeadlineAlerts({ user, authSource, items, current }: {
  user: string;
  authSource: AuthSource;
  items?: HistoryItem[];
  current?: { id: string | null; session: Session | null };
}) {
  const isCloud = authSource === "supabase";
  const [loaded, setLoaded] = useState<HistoryItem[]>(() => (items || isCloud ? [] : listHistory(user)));
  const [now, setNow] = useState(() => Date.now());
  const [toasts, setToasts] = useState<Notice[]>([]);
  const startedAt = useRef(Date.now());
  const seen = useRef<Record<string, 1> | null>(null);

  // Load briefs (only when the page did not hand them over).
  useEffect(() => {
    if (items) return;
    if (!isCloud) {
      const refresh = () => setLoaded(listHistory(user));
      refresh();
      return onHistoryChange(refresh);
    }
    let cancelled = false;
    const load = () => {
      if (document.hidden) return;
      void fetchHistoryAndTrashCloud(user).then((res) => { if (!cancelled && res.ok) setLoaded(res.data.history); });
    };
    load();
    const id = window.setInterval(load, CLOUD_REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => { cancelled = true; window.clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, [items, isCloud, user]);

  // Clock tick, paused while the tab is hidden.
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const id = window.setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, []);

  const base = items ?? loaded;
  const curId = current?.id ?? null;
  const curSession = current?.session ?? null;
  const merged = useMemo(() => {
    if (!curId || !curSession || !curSession.messages.length) return base;
    const old = base.find((i) => i.id === curId);
    const item: HistoryItem = old
      ? { ...old, session: curSession, title: old.renamed ? old.title : titleOf(curSession) }
      : { id: curId, title: titleOf(curSession), createdAt: startedAt.current, updatedAt: startedAt.current, done: false, session: curSession };
    return old ? base.map((i) => (i.id === curId ? item : i)) : [item, ...base];
  }, [base, curId, curSession]);

  const notices = useMemo(() => noticesFor(merged, now), [merged, now]);

  // Pop up anything not shown before.
  useEffect(() => {
    if (!seen.current) seen.current = readSeen(user);
    const fresh = notices.filter((n) => !seen.current![`${n.id}:${n.kind}:${n.due.getTime()}`]);
    if (!fresh.length) return;
    fresh.forEach((n) => { seen.current![`${n.id}:${n.kind}:${n.due.getTime()}`] = 1; });
    writeSeen(user, seen.current);
    setToasts((prev) => [...fresh, ...prev.filter((p) => !fresh.some((f) => f.id === p.id))].slice(0, MAX_SHOWN));
  }, [notices, user]);

  const dismiss = (id: string) => setToasts((prev) => prev.filter((n) => n.id !== id));
  return { notices, toasts, dismiss };
}
