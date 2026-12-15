import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

/** True when both Supabase variables are set; cloud accounts and cloud brief storage need them. */
export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

const NOT_CONFIGURED =
  "Cloud accounts are not configured on this machine (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are not set). The demo accounts still work locally.";

/**
 * Stand-in used for local development without Supabase credentials. It reports that nobody is signed in, so the app
 * runs on local (demo) storage, and every cloud call resolves with an error instead of throwing at startup.
 */
function offlineClient(): SupabaseClient {
  const error = { message: NOT_CONFIGURED, name: "SupabaseNotConfigured", status: 503 };
  const failed = { data: null, error };
  // a query builder whose every method chains, and which resolves to the "not configured" error when awaited
  const query: unknown = new Proxy(function () {}, {
    get: (_target, prop) =>
      prop === "then" ? (resolve: (v: typeof failed) => unknown) => resolve(failed) : () => query,
    apply: () => query,
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    refreshSession: async () => ({ data: { session: null, user: null }, error }),
    signUp: async () => ({ data: { session: null, user: null }, error }),
    signInWithPassword: async () => ({ data: { session: null, user: null }, error }),
    signOut: async () => ({ error: null }),
    updateUser: async () => ({ data: { user: null }, error }),
  };
  return { auth, from: () => query, rpc: () => query } as unknown as SupabaseClient;
}

if (!isSupabaseConfigured && import.meta.env.DEV) {
  console.warn(NOT_CONFIGURED);
}

/** Configured Supabase client with persistent sessions and automatic token refresh (offline stand-in without keys). */
export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabasePublishableKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : offlineClient();
