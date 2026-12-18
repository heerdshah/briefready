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

export type VerificationOutcome =
  /** `where`: "link" = opened from the email link; "signup-tab" = the tab that created the account;
   *  "created" = account created and ready at once (email confirmation is off in Supabase). */
  | { status: "verified"; email: string; where?: "link" | "signup-tab" | "created"; needsConfirmation?: boolean }
  | { status: "failed"; reason: "expired" | "invalid" };

/** Decodes the email claim from a Supabase JWT so the sign-in form can be pre-filled. Never throws. */
function emailFromToken(token: string | null): string {
  try {
    const part = token?.split(".")[1];
    if (!part) return "";
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(decodeURIComponent(escape(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)))));
    return typeof json.email === "string" ? json.email : "";
  } catch { return ""; }
}

/**
 * Reads the redirect that Supabase performs after the visitor clicks the verification link in their inbox.
 * This must run BEFORE createClient, because the client strips the URL parameters on start-up.
 * The address is already confirmed on Supabase's side at this point; we deliberately do not keep the temporary
 * session from the link, so the visitor signs in with their own credentials as the pop-up tells them.
 */
function readVerification(): VerificationOutcome | null {
  try {
    const hash = new URLSearchParams(window.location.hash.replace(/^#\/?/, ""));
    const query = new URLSearchParams(window.location.search);
    const get = (k: string) => hash.get(k) ?? query.get(k);
    const err = get("error_code") ?? get("error");
    let outcome: VerificationOutcome | null = null;
    if (get("type") === "signup" && get("access_token")) {
      outcome = { status: "verified", email: emailFromToken(get("access_token")) };
    } else if (err && /otp_expired|access_denied|invalid|expired/i.test(`${err} ${get("error_description") ?? ""}`)) {
      outcome = { status: "failed", reason: /expired/i.test(`${err} ${get("error_description") ?? ""}`) ? "expired" : "invalid" };
    }
    if (outcome) window.history.replaceState(null, "", window.location.pathname);
    return outcome;
  } catch { return null; }
}

/** Set once at start-up when this page load came from an email verification link. */
export const verificationOutcome: VerificationOutcome | null = readVerification();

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
