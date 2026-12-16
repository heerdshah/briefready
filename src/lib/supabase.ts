import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

const missing: string[] = [];
if (!supabaseUrl) missing.push("VITE_SUPABASE_URL");
if (!supabasePublishableKey) missing.push("VITE_SUPABASE_PUBLISHABLE_KEY");

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    `Missing required Supabase environment variable(s): ${missing.join(", ")}. Add them to .env.local before running the app.`,
  );
}

export type VerificationOutcome =
  | { status: "verified"; email: string }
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

/** Configured Supabase client with persistent sessions and automatic token refresh. */
export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
