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

/** Configured Supabase client with persistent sessions and automatic token refresh. */
export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
