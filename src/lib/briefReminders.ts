import {
  createBriefReminderSyncer,
  fetchEmailReminderPreference,
  updateEmailReminderPreference,
  type EmailReminderPreference,
  type ReminderPreferencesQueryClient,
  type ReminderSyncResult,
} from "./briefReminderClient";
import { briefDeadlineFor } from "./deadlines";
import type { HistoryItem } from "./storage";
import { supabase } from "./supabase";

export type { EmailReminderPreference, ReminderSyncResult };

function getApiBase(): string {
  return ((import.meta as unknown as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
}

export const hasReminderSyncEndpoint = (): boolean => Boolean(getApiBase());

async function getAccessToken(): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return null;
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

const syncer = createBriefReminderSyncer({
  extractDeadline: briefDeadlineFor,
  getApiBase,
  getAccessToken,
});

export const noteLoadedBriefDeadlines = (items: readonly HistoryItem[]): void => {
  syncer.noteLoadedBriefs(items);
};

export const clearBriefReminderState = (briefId: string): void => {
  syncer.clearBriefState(briefId);
};

export const resetBriefReminderSyncState = (): void => {
  syncer.reset();
};

export const syncBriefReminderCloud = (
  item: HistoryItem,
  options?: { force?: boolean },
): Promise<ReminderSyncResult> => syncer.syncBrief(item, options);

export const syncAllBriefRemindersCloud = (
  items: readonly HistoryItem[],
  options?: { force?: boolean },
): Promise<ReminderSyncResult> => syncer.syncBriefs(items, options);

export async function getEmailReminderPreferenceCloud(): Promise<
  { ok: true; data: EmailReminderPreference } | { ok: false; error: string }
> {
  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  const uid = sessionData.session?.user?.id;
  if (sessionErr || !uid) {
    return { ok: false, error: "Your session has expired. Please sign in again." };
  }
  return fetchEmailReminderPreference(supabase as unknown as ReminderPreferencesQueryClient, uid);
}

export async function setEmailReminderPreferenceCloud(
  enabled: boolean,
  currentTimezone?: string,
): Promise<{ ok: true; data: EmailReminderPreference } | { ok: false; error: string }> {
  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  const uid = sessionData.session?.user?.id;
  if (sessionErr || !uid) {
    return { ok: false, error: "Your session has expired. Please sign in again." };
  }
  return updateEmailReminderPreference(
    supabase as unknown as ReminderPreferencesQueryClient,
    uid,
    enabled,
    { currentTimezone },
  );
}
