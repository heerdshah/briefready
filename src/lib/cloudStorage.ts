import type { Msg, Session } from "../engine/types";
import {
  listHistory,
  listTrash,
  loadCurrent,
  saveCurrent,
  titleOf,
  TRASH_DAYS,
  type HistoryItem,
  type TrashItem,
} from "./storage";
import { supabase } from "./supabase";

const DAY = 86_400_000;
const RESERVED_DEMO_USERNAMES = new Set(["demo_freelancer", "demo_studio"]);
const MIGRATION_MARKER_PREFIX = "briefready:migrated:v1";

export const isTrashExpired = (deletedAt: number, now: number = Date.now()): boolean =>
  deletedAt <= now - TRASH_DAYS * DAY;

export type CloudResult<T = void> = T extends void
  ? { ok: true; warning?: string } | { ok: false; error: string }
  : { ok: true; data: T; warning?: string } | { ok: false; error: string };

interface BriefRow {
  id: string;
  user_id: string;
  local_id: string | null;
  title: string;
  done: boolean;
  starred: boolean;
  renamed: boolean;
  session: Session;
  message_times: Record<string, number> | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface MigrationSummary {
  migrated: number;
  matched: number;
  skipped: boolean;
}

const knownCloudBriefs = new Set<string>();
const inflightMigrations = new Map<string, Promise<CloudResult<MigrationSummary>>>();
let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task, task);
  writeChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function flushCloudSaves(): Promise<void> {
  await writeChain.catch(() => undefined);
}

export function createCloudBriefId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeTitle(raw: string): string {
  return raw.trim().slice(0, 120) || "Untitled brief";
}

function filterMessageTimes(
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

export function alignMessageTimes(
  prevTimes: Record<string, number>,
  messages: Msg[],
  now: number = Date.now(),
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of messages) {
    const existing = prevTimes[m.id];
    out[m.id] = typeof existing === "number" && Number.isFinite(existing) ? existing : now;
  }
  return out;
}

function rowToHistoryItem(row: BriefRow): HistoryItem {
  const messages = Array.isArray(row.session?.messages) ? row.session.messages : [];
  const times = filterMessageTimes(row.message_times, messages);
  return {
    id: row.id,
    title: row.title,
    createdAt: Date.parse(row.created_at),
    updatedAt: Date.parse(row.updated_at),
    done: row.done,
    starred: row.starred,
    renamed: row.renamed,
    session: row.session,
    times: Object.keys(times).length ? times : undefined,
  };
}

function rowToTrashItem(row: BriefRow): TrashItem {
  return {
    ...rowToHistoryItem(row),
    deletedAt: row.deleted_at ? Date.parse(row.deleted_at) : Date.now(),
  };
}

function markKnown(uid: string, briefId: string) {
  knownCloudBriefs.add(`${uid}:${briefId}`);
}

function isKnown(uid: string, briefId: string): boolean {
  return knownCloudBriefs.has(`${uid}:${briefId}`);
}

function readableCloudError(message?: string): string {
  const lower = (message ?? "").toLowerCase();
  if (lower.includes("30 days") || lower.includes("cannot be restored")) {
    return "This brief has passed the 30-day retention period and can no longer be restored.";
  }
  if (lower.includes("jwt") || lower.includes("not authenticated") || lower.includes("session")) {
    return "Your session expired. Please sign in again.";
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Could not reach cloud storage. Check your connection and try again.";
  }
  if (lower.includes("permission denied") || lower.includes("row-level security")) {
    return "You do not have permission to update this brief.";
  }
  return message || "Could not sync briefs with cloud storage. Please try again.";
}

async function getAuthUserId(): Promise<CloudResult<string>> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    const uid = data.session?.user?.id;
    if (!uid) return { ok: false, error: "Please sign in again to access your saved briefs." };
    return { ok: true, data: uid };
  } catch {
    return { ok: false, error: "Could not reach cloud storage. Check your connection and try again." };
  }
}

function markerKey(uid: string, username: string): string {
  return `${MIGRATION_MARKER_PREFIX}:${uid}:${username.trim().toLowerCase()}`;
}

function readMarker(uid: string, username: string): boolean {
  try {
    return localStorage.getItem(markerKey(uid, username)) === "1";
  } catch {
    return false;
  }
}

function writeMarker(uid: string, username: string): void {
  try {
    localStorage.setItem(markerKey(uid, username), "1");
  } catch {
    /* ignore storage quota failures */
  }
}

/**
 * Idempotent one-time migration of a Supabase user's pre-existing localStorage briefs
 * into `public.briefs`, keeping all localStorage keys intact as a backup.
 */
export async function migrateLocalBriefsToSupabase(username: string): Promise<CloudResult<MigrationSummary>> {
  const normalizedUser = username.trim().toLowerCase();
  if (!normalizedUser || RESERVED_DEMO_USERNAMES.has(normalizedUser)) {
    return { ok: true, data: { migrated: 0, matched: 0, skipped: true } };
  }

  const inflightKey = normalizedUser;
  const existing = inflightMigrations.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<CloudResult<MigrationSummary>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    if (readMarker(uid, username)) {
      return { ok: true, data: { migrated: 0, matched: 0, skipped: true } };
    }

    const now = Date.now();
    const localCurrent = loadCurrent(username);
    const localHistory = listHistory(username);
    const localTrash = listTrash(username).filter(
      (t) => Array.isArray(t.session?.messages) && t.session.messages.length > 0 && now - t.deletedAt <= TRASH_DAYS * DAY,
    );

    type Candidate = {
      fromHistory: boolean;
      row: {
        user_id: string;
        local_id: string;
        title: string;
        done: boolean;
        starred: boolean;
        renamed: boolean;
        session: Session;
        message_times: Record<string, number>;
        created_at: string;
        updated_at: string;
        deleted_at: string | null;
      };
    };

    const candidates = new Map<string, Candidate>();

    // 1. Trash first (active history overrides if same local_id exists in both).
    for (const t of localTrash) {
      candidates.set(t.id, {
        fromHistory: false,
        row: {
          user_id: uid,
          local_id: t.id,
          title: safeTitle(t.title),
          done: !!t.done,
          starred: !!t.starred,
          renamed: !!t.renamed,
          session: t.session,
          message_times: filterMessageTimes(t.times, t.session.messages),
          created_at: new Date(t.createdAt).toISOString(),
          updated_at: new Date(t.updatedAt).toISOString(),
          deleted_at: new Date(t.deletedAt).toISOString(),
        },
      });
    }

    // 2. Active history overrides any same-ID trash entry.
    for (const h of localHistory) {
      if (!Array.isArray(h.session?.messages) || h.session.messages.length === 0) continue;
      candidates.set(h.id, {
        fromHistory: true,
        row: {
          user_id: uid,
          local_id: h.id,
          title: safeTitle(h.title),
          done: !!h.done,
          starred: !!h.starred,
          renamed: !!h.renamed,
          session: h.session,
          message_times: filterMessageTimes(h.times, h.session.messages),
          created_at: new Date(h.createdAt).toISOString(),
          updated_at: new Date(h.updatedAt).toISOString(),
          deleted_at: null,
        },
      });
    }

    // 3. Unsaved or newer `current` brief precedence (never undelete trash).
    let currentCandidateLocalId: string | null = null;
    if (localCurrent && Array.isArray(localCurrent.session?.messages) && localCurrent.session.messages.length > 0) {
      const hit = candidates.get(localCurrent.id);
      if (hit) {
        if (hit.fromHistory) {
          hit.row.session = localCurrent.session;
          if (!hit.row.renamed) {
            hit.row.title = safeTitle(titleOf(localCurrent.session));
          }
          hit.row.message_times = filterMessageTimes(hit.row.message_times, localCurrent.session.messages);
          currentCandidateLocalId = localCurrent.id;
        }
        // If `hit.fromHistory === false`, the brief exists only in trash: leave deleted and do not set current.
      } else {
        candidates.set(localCurrent.id, {
          fromHistory: true,
          row: {
            user_id: uid,
            local_id: localCurrent.id,
            title: safeTitle(titleOf(localCurrent.session)),
            done: false,
            starred: false,
            renamed: false,
            session: localCurrent.session,
            message_times: {},
            created_at: new Date(now).toISOString(),
            updated_at: new Date(now).toISOString(),
            deleted_at: null,
          },
        });
        currentCandidateLocalId = localCurrent.id;
      }
    }

    if (candidates.size === 0) {
      const { error: profCheckErr } = await supabase.from("profiles").select("id").eq("id", uid).single();
      if (profCheckErr) return { ok: false, error: readableCloudError(profCheckErr.message) };
      writeMarker(uid, username);
      return { ok: true, data: { migrated: 0, matched: 0, skipped: false } };
    }

    const candidateList = Array.from(candidates.values()).map((c) => c.row);
    const candidateLocalIds = candidateList.map((c) => c.local_id);

    const { data: preExisting, error: preErr } = await supabase
      .from("briefs")
      .select("id, local_id")
      .eq("user_id", uid)
      .in("local_id", candidateLocalIds);
    if (preErr) return { ok: false, error: readableCloudError(preErr.message) };
    const preExistingCount = preExisting?.length ?? 0;

    const { data: insertedRows, error: upsertErr } = await supabase
      .from("briefs")
      .upsert(candidateList, { onConflict: "user_id,local_id", ignoreDuplicates: true })
      .select("id, local_id");
    if (upsertErr) return { ok: false, error: readableCloudError(upsertErr.message) };

    const { data: verifiedRows, error: verifyErr } = await supabase
      .from("briefs")
      .select("id, local_id, deleted_at")
      .eq("user_id", uid)
      .in("local_id", candidateLocalIds);
    if (verifyErr) return { ok: false, error: readableCloudError(verifyErr.message) };

    const verifiedSet = new Set((verifiedRows ?? []).map((r) => r.local_id).filter(Boolean));
    for (const lid of candidateLocalIds) {
      if (!verifiedSet.has(lid)) {
        return { ok: false, error: "Could not verify all local briefs in cloud storage." };
      }
    }

    for (const r of verifiedRows ?? []) {
      markKnown(uid, r.id);
    }

    if (currentCandidateLocalId) {
      const targetRow = (verifiedRows ?? []).find(
        (r) => r.local_id === currentCandidateLocalId && r.deleted_at === null,
      );
      if (targetRow) {
        const { data: prof } = await supabase.from("profiles").select("current_brief_id").eq("id", uid).maybeSingle();
        if (prof && prof.current_brief_id === null) {
          await supabase
            .from("profiles")
            .update({ current_brief_id: targetRow.id })
            .eq("id", uid)
            .is("current_brief_id", null);
        }
      }
    }

    writeMarker(uid, username);
    const insertedCount = insertedRows?.length ?? 0;
    return {
      ok: true,
      data: {
        migrated: insertedCount,
        matched: Math.max(preExistingCount, (verifiedRows?.length ?? 0) - insertedCount),
        skipped: false,
      },
    };
  })();

  inflightMigrations.set(inflightKey, promise);
  try {
    return await promise;
  } finally {
    inflightMigrations.delete(inflightKey);
  }
}

export async function fetchCurrentBriefCloud(username: string): Promise<CloudResult<HistoryItem | null>> {
  await flushCloudSaves();
  await migrateLocalBriefsToSupabase(username);

  const authRes = await getAuthUserId();
  if (!authRes.ok) return authRes;
  const uid = authRes.data;

  const { data: profile, error: profErr } = await supabase
    .from("profiles")
    .select("current_brief_id")
    .eq("id", uid)
    .maybeSingle();
  if (profErr) return { ok: false, error: readableCloudError(profErr.message) };
  if (!profile) {
    return { ok: false, error: "Could not find your cloud profile. Try signing out and signing back in." };
  }
  if (!profile.current_brief_id) return { ok: true, data: null };

  const { data: row, error: briefErr } = await supabase
    .from("briefs")
    .select("*")
    .eq("id", profile.current_brief_id)
    .eq("user_id", uid)
    .is("deleted_at", null)
    .maybeSingle();
  if (briefErr) return { ok: false, error: readableCloudError(briefErr.message) };
  if (!row) return { ok: true, data: null };

  const typed = row as BriefRow;
  markKnown(uid, typed.id);
  return { ok: true, data: rowToHistoryItem(typed) };
}

export async function fetchHistoryAndTrashCloud(
  username: string,
): Promise<CloudResult<{ history: HistoryItem[]; trash: TrashItem[]; migrationError?: string }>> {
  await flushCloudSaves();
  const migRes = await migrateLocalBriefsToSupabase(username);

  const authRes = await getAuthUserId();
  if (!authRes.ok) return authRes;
  const uid = authRes.data;

  const cutoff = Date.now() - TRASH_DAYS * DAY;
  const cutoffIso = new Date(cutoff).toISOString();

  // Fetch active briefs and restorable trash within the 30-day retention window.
  // Permanent deletion of expired trash runs in PostgreSQL via public.purge_expired_trash().
  const { data, error } = await supabase
    .from("briefs")
    .select("*")
    .eq("user_id", uid)
    .or(`deleted_at.is.null,deleted_at.gt.${cutoffIso}`)
    .order("updated_at", { ascending: false });
  if (error) return { ok: false, error: readableCloudError(error.message) };

  const history: HistoryItem[] = [];
  const trash: TrashItem[] = [];

  for (const row of (data ?? []) as BriefRow[]) {
    markKnown(uid, row.id);
    if (row.deleted_at === null) {
      history.push(rowToHistoryItem(row));
    } else if (!isTrashExpired(Date.parse(row.deleted_at))) {
      trash.push(rowToTrashItem(row));
    }
  }

  history.sort((a, b) => b.updatedAt - a.updatedAt);
  trash.sort((a, b) => b.deletedAt - a.deletedAt);

  return {
    ok: true,
    data: {
      history,
      trash,
      migrationError: migRes.ok ? undefined : migRes.error,
    },
  };
}

export async function saveBriefCloud(
  username: string,
  id: string,
  session: Session,
  meta: { title: string; renamed: boolean; messageTimes: Record<string, number> },
): Promise<CloudResult> {
  return enqueueWrite(async (): Promise<CloudResult> => {
    await migrateLocalBriefsToSupabase(username);
    if (!session.messages.length) return { ok: true };

    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;
    const title = safeTitle(meta.title);

    let inserted = false;
    if (!isKnown(uid, id)) {
      const { error: insErr } = await supabase.from("briefs").insert({
        id,
        user_id: uid,
        title,
        done: false,
        starred: false,
        renamed: meta.renamed,
        session,
        message_times: meta.messageTimes,
      });

      if (insErr) {
        if (insErr.code === "23505") {
          markKnown(uid, id);
        } else {
          return { ok: false, error: readableCloudError(insErr.message) };
        }
      } else {
        markKnown(uid, id);
        inserted = true;
      }
    }

    if (!inserted && isKnown(uid, id)) {
      const { data: updated, error: updErr } = await supabase
        .from("briefs")
        .update({
          title,
          renamed: meta.renamed,
          session,
          message_times: meta.messageTimes,
        })
        .eq("id", id)
        .eq("user_id", uid)
        .is("deleted_at", null)
        .select("id")
        .maybeSingle();
      if (updErr) return { ok: false, error: readableCloudError(updErr.message) };
      if (!updated) return { ok: false, error: "This brief is no longer in your active history." };
    }

    const { error: ptrErr } = await supabase.from("profiles").update({ current_brief_id: id }).eq("id", uid);
    if (ptrErr) return { ok: false, error: readableCloudError(ptrErr.message) };

    saveCurrent(username, id, session);
    return { ok: true };
  });
}

export async function setCurrentBriefCloud(
  username: string,
  id: string | null,
  session: Session | null,
): Promise<CloudResult> {
  return enqueueWrite(async (): Promise<CloudResult> => {
    await migrateLocalBriefsToSupabase(username);

    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const { error } = await supabase.from("profiles").update({ current_brief_id: id }).eq("id", uid);
    if (error) return { ok: false, error: readableCloudError(error.message) };

    saveCurrent(username, id, session);
    return { ok: true };
  });
}

export async function toggleDoneCloud(id: string, done: boolean): Promise<CloudResult<HistoryItem>> {
  return enqueueWrite(async (): Promise<CloudResult<HistoryItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const { data, error } = await supabase
      .from("briefs")
      .update({ done })
      .eq("id", id)
      .eq("user_id", uid)
      .is("deleted_at", null)
      .select("*")
      .single();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    return { ok: true, data: rowToHistoryItem(data as BriefRow) };
  });
}

export async function toggleStarCloud(id: string, starred: boolean): Promise<CloudResult<HistoryItem>> {
  return enqueueWrite(async (): Promise<CloudResult<HistoryItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const { data, error } = await supabase
      .from("briefs")
      .update({ starred })
      .eq("id", id)
      .eq("user_id", uid)
      .is("deleted_at", null)
      .select("*")
      .single();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    return { ok: true, data: rowToHistoryItem(data as BriefRow) };
  });
}

export async function renameBriefCloud(id: string, nextTitle: string): Promise<CloudResult<HistoryItem>> {
  const title = nextTitle.trim().slice(0, 120);
  if (!title) return { ok: false, error: "Enter a project name." };

  return enqueueWrite(async (): Promise<CloudResult<HistoryItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const { data, error } = await supabase
      .from("briefs")
      .update({ title, renamed: true })
      .eq("id", id)
      .eq("user_id", uid)
      .is("deleted_at", null)
      .select("*")
      .single();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    return { ok: true, data: rowToHistoryItem(data as BriefRow) };
  });
}

export async function duplicateBriefCloud(source: HistoryItem): Promise<CloudResult<HistoryItem>> {
  return enqueueWrite(async (): Promise<CloudResult<HistoryItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const now = Date.now();
    const id = createCloudBriefId();
    const times = alignMessageTimes({}, source.session.messages ?? [], now);

    const { data, error } = await supabase
      .from("briefs")
      .insert({
        id,
        user_id: uid,
        title: safeTitle(`Copy of ${source.title.slice(0, 112)}`),
        done: false,
        starred: false,
        renamed: true,
        session: source.session,
        message_times: times,
      })
      .select("*")
      .single();
    if (error) return { ok: false, error: readableCloudError(error.message) };

    const row = data as BriefRow;
    markKnown(uid, row.id);
    return { ok: true, data: rowToHistoryItem(row) };
  });
}

export async function softDeleteBriefCloud(id: string): Promise<CloudResult<TrashItem>> {
  return enqueueWrite(async (): Promise<CloudResult<TrashItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    const { data, error } = await supabase
      .from("briefs")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", uid)
      .is("deleted_at", null)
      .select("*")
      .single();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    return { ok: true, data: rowToTrashItem(data as BriefRow) };
  });
}

export async function restoreBriefCloud(id: string): Promise<CloudResult<HistoryItem>> {
  return enqueueWrite(async (): Promise<CloudResult<HistoryItem>> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;
    const cutoffIso = new Date(Date.now() - TRASH_DAYS * DAY).toISOString();

    const { data, error } = await supabase
      .from("briefs")
      .update({ deleted_at: null })
      .eq("id", id)
      .eq("user_id", uid)
      .not("deleted_at", "is", null)
      .gt("deleted_at", cutoffIso)
      .select("*")
      .maybeSingle();
    if (error) return { ok: false, error: readableCloudError(error.message) };
    if (!data) {
      return { ok: false, error: "This brief has passed the 30-day retention period and can no longer be restored." };
    }
    return { ok: true, data: rowToHistoryItem(data as BriefRow) };
  });
}

export async function purgeTrashCloud(id?: string): Promise<CloudResult> {
  return enqueueWrite(async (): Promise<CloudResult> => {
    const authRes = await getAuthUserId();
    if (!authRes.ok) return authRes;
    const uid = authRes.data;

    let query = supabase.from("briefs").delete().eq("user_id", uid).not("deleted_at", "is", null);
    if (id) query = query.eq("id", id);

    const { error } = await query;
    if (error) return { ok: false, error: readableCloudError(error.message) };
    return { ok: true };
  });
}

/** Clears only the deleted Supabase user's migration marker and in-memory cloud cache. */
export function clearCloudUserCache(uid: string, username: string): void {
  const cleanUid = uid.trim();
  const normUser = username.trim().toLowerCase();
  if (!cleanUid) return;

  for (const key of Array.from(knownCloudBriefs)) {
    if (key.startsWith(`${cleanUid}:`)) knownCloudBriefs.delete(key);
  }
  if (normUser) inflightMigrations.delete(normUser);

  try {
    const uidPrefix = `${MIGRATION_MARKER_PREFIX}:${cleanUid}:`;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(uidPrefix)) toRemove.push(k);
    }
    if (normUser) toRemove.push(markerKey(cleanUid, username));
    for (const k of new Set(toRemove)) localStorage.removeItem(k);
  } catch {
    /* ignore storage unavailable */
  }
}
