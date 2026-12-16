import type { Msg, Session } from "../engine/types";
import type { HistoryItem } from "./storage";

export interface BriefRow {
  id: string;
  user_id: string;
  local_id: string | null;
  title: string;
  done: boolean;
  completed_at: string | null;
  starred: boolean;
  renamed: boolean;
  session: Session;
  message_times: Record<string, number> | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export function normalizeCompletedAt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function filterMessageTimes(
  times: Record<string, number> | null | undefined,
  messages: Msg[],
): Record<string, number> {
  if (!times || typeof times !== "object" || !messages.length) return {};
  const validIds = new Set(messages.map((m) => m.id));
  const out: Record<string, number> = {};
  for (const [msgId, ts] of Object.entries(times)) {
    if (validIds.has(msgId) && typeof ts === "number" && Number.isFinite(ts)) {
      out[msgId] = ts;
    }
  }
  return out;
}

export function briefRowToHistoryItem(row: BriefRow): HistoryItem {
  const messages = Array.isArray(row.session?.messages) ? row.session.messages : [];
  const times = filterMessageTimes(row.message_times, messages);
  return {
    id: row.id,
    title: row.title,
    createdAt: Date.parse(row.created_at),
    updatedAt: Date.parse(row.updated_at),
    done: row.done,
    completedAt: row.done ? normalizeCompletedAt(row.completed_at) : null,
    starred: row.starred,
    renamed: row.renamed,
    session: row.session,
    times: Object.keys(times).length ? times : undefined,
  };
}

export function buildCloudDonePayload(done: boolean, now: number = Date.now()): {
  done: boolean;
  completed_at: string | null;
} {
  return {
    done,
    completed_at: done ? new Date(now).toISOString() : null,
  };
}

export interface MigratedBriefRow {
  user_id: string;
  local_id: string;
  title: string;
  done: boolean;
  completed_at: string | null;
  starred: boolean;
  renamed: boolean;
  session: Session;
  message_times: Record<string, number>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Maps a localStorage HistoryItem/TrashItem into a cloud insert candidate row,
 * preserving `completed_at = null` for legacy completed briefs without invented timestamps.
 */
export function toMigratedBriefRow(
  uid: string,
  item: Pick<HistoryItem, "id" | "done" | "completedAt" | "starred" | "renamed" | "session" | "times" | "createdAt" | "updatedAt">,
  title: string,
  deletedAt: number | null,
): MigratedBriefRow {
  const done = !!item.done;
  return {
    user_id: uid,
    local_id: item.id,
    title,
    done,
    completed_at: done ? normalizeCompletedAt(item.completedAt) : null,
    starred: !!item.starred,
    renamed: !!item.renamed,
    session: item.session,
    message_times: filterMessageTimes(item.times, item.session.messages ?? []),
    created_at: new Date(item.createdAt).toISOString(),
    updated_at: new Date(item.updatedAt).toISOString(),
    deleted_at: deletedAt !== null ? new Date(deletedAt).toISOString() : null,
  };
}

export interface BriefsUpdateClient {
  from(table: "briefs"): {
    update(values: { done: boolean; completed_at: string | null }): {
      eq(col: string, val: string): {
        eq(col: string, val: string): {
          is(col: string, val: null): {
            select(columns: "*"): {
              single(): Promise<{ data: unknown; error: { message?: string } | null }>;
            };
          };
        };
      };
    };
  };
}

/**
 * Persists a completion toggle (`done` + `completed_at`) for an active cloud brief.
 * Clearing `done` always clears `completed_at` to prevent stale timestamps.
 */
export async function persistBriefDoneCloud(
  client: BriefsUpdateClient,
  uid: string,
  id: string,
  done: boolean,
  now: number = Date.now(),
): Promise<{ ok: true; data: HistoryItem } | { ok: false; errorMessage?: string }> {
  const payload = buildCloudDonePayload(done, now);
  const { data, error } = await client
    .from("briefs")
    .update(payload)
    .eq("id", id)
    .eq("user_id", uid)
    .is("deleted_at", null)
    .select("*")
    .single();
  if (error) return { ok: false, errorMessage: error.message };
  return { ok: true, data: briefRowToHistoryItem(data as BriefRow) };
}
