/**
 * Front-end-only accounts for the prototype, with Supabase Auth registration added incrementally.
 * Legacy local accounts live in this browser's localStorage until login/session/account settings are migrated.
 */
import { clearCloudUserCache, flushCloudSaves } from "./cloudStorage";
import { clearUserData } from "./storage";
import { supabase } from "./supabase";

const USERS = "briefready:users:v1";
const CURRENT = "briefready:user:v1";

interface UserRec { name: string; salt: string; hash: string; created: number }
type UserMap = Record<string, UserRec>;
export type AuthSource = "supabase" | "demo";
export interface AuthSession { user: string; source: AuthSource }
export type AuthResult = { ok: true; user: string } | { ok: false; error: string };
export type SignOutResult = { ok: true } | { ok: false; error: string };
export type SignUpResult =
  | { ok: true; user: string; email: string; needsConfirmation: boolean }
  | { ok: false; error: string };

export const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 6;

const readUsers = (): UserMap => {
  try { const r = localStorage.getItem(USERS); return r ? (JSON.parse(r) as UserMap) : {}; } catch { return {}; }
};
const writeUsers = (u: UserMap): boolean => {
  try { localStorage.setItem(USERS, JSON.stringify(u)); return true; } catch { return false; }
};

async function digest(text: string): Promise<string> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch { /* fall through */ }
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return "f" + (h >>> 0).toString(16);
}

function makeSalt(): string {
  try {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Array.from(a).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return Math.random().toString(16).slice(2) + Date.now().toString(16);
  }
}

export const getUser = (): string | null => {
  try {
    const name = localStorage.getItem(CURRENT);
    if (!name) return null;
    return readUsers()[name.toLowerCase()] ? readUsers()[name.toLowerCase()].name : null;
  } catch { return null; }
};

const setCurrent = (name: string | null) => {
  try { if (name) localStorage.setItem(CURRENT, name); else localStorage.removeItem(CURRENT); } catch { /* storage unavailable */ }
};

function readableSignUpError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("already registered") || lower.includes("already been registered")) {
    return "An account with this email already exists. Try signing in instead.";
  }
  if (lower.includes("rate limit") || lower.includes("too many requests") || lower.includes("email rate")) {
    return "Too many registration attempts. Please wait a moment and try again.";
  }
  if (lower.includes("invalid") && lower.includes("email")) {
    return "Enter a valid email address.";
  }
  if (lower.includes("password")) {
    return message;
  }
  return message || "Could not create your account. Please try again.";
}

/** Registers a new user via Supabase Auth with email, password, and username metadata. */
let signingUp = false;
/** True while signUp runs: the app ignores the brief sign-in Supabase reports during it. */
export const isSigningUp = () => signingUp;

export async function signUp(username: string, email: string, password: string): Promise<SignUpResult> {
  const name = username.trim();
  const mail = email.trim().toLowerCase();
  if (!name || !mail || !password) {
    return { ok: false, error: "Please fill in all required fields." };
  }
  if (!USERNAME_RE.test(name)) {
    return { ok: false, error: "Username must be 3 to 20 characters: letters, numbers, dot or underscore." };
  }
  if (!EMAIL_RE.test(mail)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (password.length < MIN_PASSWORD) {
    return { ok: false, error: `Password must be at least ${MIN_PASSWORD} characters.` };
  }

  signingUp = true;
  try {
    const { data, error } = await supabase.auth.signUp({
      email: mail,
      password,
      options: {
        data: { username: name },
        // return to the page the visitor signed up from, so the "account verified" pop-up opens there
        // (the origin must be listed under Authentication > URL Configuration > Redirect URLs in Supabase)
        emailRedirectTo: `${window.location.origin}/`,
      },
    });
    if (error) return { ok: false, error: readableSignUpError(error.message) };
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return { ok: false, error: "An account with this email already exists. Try signing in instead." };
    }
    if (!data.user) {
      return { ok: false, error: "Could not create your account. Please try again." };
    }
    // Account usable at once (email confirmation off): end the automatic session so the visitor
    // signs in with the credentials they just chose, as the pop-up asks them to.
    if (data.session) await supabase.auth.signOut({ scope: "local" });
    return {
      ok: true,
      user: name,
      email: data.user.email ?? mail,
      needsConfirmation: !data.session,
    };
  } catch {
    return { ok: false, error: "Could not reach the authentication service. Please check your connection and try again." };
  } finally {
    signingUp = false;
  }
}

/** Legacy local-only signup preserved exclusively for the prototype demo buttons until login is migrated. */
export async function signUpLocal(username: string, password: string): Promise<AuthResult> {
  const name = username.trim();
  if (!USERNAME_RE.test(name)) return { ok: false, error: "Username must be 3 to 20 characters: letters, numbers, dot or underscore." };
  if (password.length < MIN_PASSWORD) return { ok: false, error: `Password must be at least ${MIN_PASSWORD} characters.` };
  const users = readUsers();
  if (users[name.toLowerCase()]) return { ok: false, error: "That username is already taken. Choose another one." };
  const salt = makeSalt();
  users[name.toLowerCase()] = { name, salt, hash: await digest(salt + password), created: Date.now() };
  if (!writeUsers(users)) return { ok: false, error: "Could not save the account. Browser storage is unavailable." };
  setCurrent(name);
  return { ok: true, user: name };
}

function readableSignInError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("email not confirmed") || lower.includes("not confirmed")) {
    return "Please verify your email address before signing in. Check your inbox for the confirmation link.";
  }
  if (lower.includes("invalid login credentials") || lower.includes("invalid credentials")) {
    return "Incorrect email or password.";
  }
  if (lower.includes("rate limit") || lower.includes("too many requests")) {
    return "Too many sign-in attempts. Please wait a moment and try again.";
  }
  return "Could not sign in. Please check your email and password and try again.";
}

/** Extracts display username from a Supabase User, falling back to email only if username metadata is missing. */
export function displayNameForSupabaseUser(user: { email?: string; user_metadata?: Record<string, unknown> }): string {
  const metaUsername = typeof user.user_metadata?.username === "string" ? user.user_metadata.username.trim() : "";
  return metaUsername || user.email || "User";
}

/** Signs in a user with email and password via Supabase Auth. */
export async function signIn(email: string, password: string): Promise<AuthResult> {
  const mail = email.trim().toLowerCase();
  if (!mail || !password) {
    return { ok: false, error: "Enter your email and password." };
  }
  if (!EMAIL_RE.test(mail)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: mail,
      password,
    });
    if (error) return { ok: false, error: readableSignInError(error.message) };
    if (!data.user || !data.session) {
      return { ok: false, error: "Could not start a session. Please try again." };
    }
    setCurrent(null); // clear any leftover local demo session pointer
    return { ok: true, user: displayNameForSupabaseUser(data.user) };
  } catch {
    return { ok: false, error: "Could not reach the authentication service. Please check your connection and try again." };
  }
}

/** Legacy local-only sign-in preserved exclusively for the prototype demo buttons. */
export async function signInLocal(username: string, password: string): Promise<AuthResult> {
  const name = username.trim();
  if (!name || !password) return { ok: false, error: "Enter your username and password." };
  const rec = readUsers()[name.toLowerCase()];
  if (!rec) return { ok: false, error: "No account with that username. Create one below." };
  if ((await digest(rec.salt + password)) !== rec.hash) return { ok: false, error: "Wrong password. Try again." };
  setCurrent(rec.name);
  return { ok: true, user: rec.name };
}

/** Ends the active Supabase session. Returns an error result without claiming logout if Supabase fails. */
export async function signOut(): Promise<SignOutResult> {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) {
      return { ok: false, error: error.message || "Could not sign out. Please try again." };
    }
    setCurrent(null);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not reach the authentication service to sign out. Please try again." };
  }
}

/** Ends a local-only demo session without touching Supabase. */
export const signOutLocal = () => setCurrent(null);

/** Checks a password for the signed-in account without changing anything. */
export async function verifyPassword(username: string, password: string): Promise<boolean> {
  const rec = readUsers()[username.toLowerCase()];
  return !!rec && (await digest(rec.salt + password)) === rec.hash;
}

function readableSettingsError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("same password") || lower.includes("different from the old password")) {
    return "Choose a password different from your current one.";
  }
  if (lower.includes("rate limit") || lower.includes("too many requests")) {
    return "Too many attempts. Please wait a moment and try again.";
  }
  if (lower.includes("session") || lower.includes("not authenticated") || lower.includes("jwt")) {
    return "Your session has expired. Please sign in again.";
  }
  return message || "Could not update your account. Please try again.";
}

const RESERVED_DEMO_USERNAMES = new Set(["demo_freelancer", "demo_studio"]);

function readableUsernameRpcError(message: string, code?: string): string {
  const lower = message.toLowerCase();
  if (
    code === "23505" ||
    lower.includes("duplicate key") ||
    lower.includes("profiles_username_lower_uidx") ||
    lower.includes("already taken") ||
    lower.includes("already exists")
  ) {
    return "That username is already taken. Choose another one.";
  }
  if (code === "42501" || lower.includes("not authenticated") || lower.includes("session") || lower.includes("jwt")) {
    return "Your session has expired. Please sign in again.";
  }
  if (code === "P0002" || lower.includes("profile not found")) {
    return "Your cloud profile could not be found. Please sign out and sign in again.";
  }
  if (code === "22023") {
    return message;
  }
  if (lower.includes("rate limit") || lower.includes("too many requests")) {
    return "Too many attempts. Please wait a moment and try again.";
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Could not reach the server. Please check your connection and try again.";
  }
  return message || "Could not update username. Please try again.";
}

/** Updates the signed-in Supabase user's canonical profile username and Auth metadata atomically via RPC. */
export async function changeSupabaseUsername(currentUsername: string, next: string): Promise<AuthResult> {
  const name = next.trim();
  if (!name) return { ok: false, error: "Enter a new username." };
  if (!USERNAME_RE.test(name)) {
    return { ok: false, error: "Username must be 3 to 20 characters: letters, numbers, dot or underscore." };
  }
  if (RESERVED_DEMO_USERNAMES.has(name.toLowerCase())) {
    return { ok: false, error: "That username is reserved for demo mode. Choose another one." };
  }
  if (name === currentUsername.trim()) {
    return { ok: false, error: "That is already your username." };
  }

  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    if (sessionErr || !sessionData.session?.user) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }

    const { data: available, error: availErr } = await supabase.rpc("is_username_available", {
      candidate: name,
    });
    if (availErr) {
      return { ok: false, error: readableUsernameRpcError(availErr.message, availErr.code) };
    }
    if (available === false) {
      return { ok: false, error: "That username is already taken. Choose another one." };
    }

    const { data: updatedUsername, error: rpcErr } = await supabase.rpc("change_my_username", {
      new_username: name,
    });
    if (rpcErr) {
      return { ok: false, error: readableUsernameRpcError(rpcErr.message, rpcErr.code) };
    }

    const finalName = typeof updatedUsername === "string" && updatedUsername.trim() ? updatedUsername.trim() : name;

    try {
      await supabase.auth.refreshSession();
    } catch {
      /* DB transaction already committed; UI updates immediately with finalName */
    }

    return { ok: true, user: finalName };
  } catch {
    return { ok: false, error: "Could not reach the authentication service. Please try again." };
  }
}

/** Verifies the current password via Supabase signInWithPassword, then updates to the new password. */
export async function changeSupabasePassword(current: string, next: string): Promise<AuthResult> {
  if (!current || !next) {
    return { ok: false, error: "Enter your current password and a new password." };
  }
  if (next.length < MIN_PASSWORD) {
    return { ok: false, error: `New password must be at least ${MIN_PASSWORD} characters.` };
  }
  if (next === current) {
    return { ok: false, error: "Choose a password different from the current one." };
  }

  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    const email = sessionData.session?.user?.email;
    if (sessionErr || !email) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }

    const { error: verifyErr } = await supabase.auth.signInWithPassword({
      email,
      password: current,
    });
    if (verifyErr) {
      const lower = verifyErr.message.toLowerCase();
      if (lower.includes("rate limit") || lower.includes("too many requests")) {
        return { ok: false, error: "Too many attempts. Please wait a moment and try again." };
      }
      return { ok: false, error: "Your current password is wrong." };
    }

    const { data, error: updateErr } = await supabase.auth.updateUser({ password: next });
    if (updateErr) return { ok: false, error: readableSettingsError(updateErr.message) };
    if (!data.user) return { ok: false, error: "Could not update password. Please try again." };
    return { ok: true, user: displayNameForSupabaseUser(data.user) };
  } catch {
    return { ok: false, error: "Could not reach the authentication service. Please try again." };
  }
}

export async function changePassword(username: string, current: string, next: string): Promise<AuthResult> {
  const users = readUsers();
  const rec = users[username.toLowerCase()];
  if (!rec) return { ok: false, error: "Account not found." };
  if ((await digest(rec.salt + current)) !== rec.hash) return { ok: false, error: "Your current password is wrong." };
  if (next.length < MIN_PASSWORD) return { ok: false, error: `New password must be at least ${MIN_PASSWORD} characters.` };
  if (next === current) return { ok: false, error: "Choose a password different from the current one." };
  const salt = makeSalt();
  users[username.toLowerCase()] = { ...rec, salt, hash: await digest(salt + next) };
  return writeUsers(users) ? { ok: true, user: rec.name } : { ok: false, error: "Could not save. Browser storage is unavailable." };
}

/** Renames the account. The caller moves the saved briefs with moveUserData (storage.ts). */
export async function changeUsername(username: string, next: string, password: string): Promise<AuthResult> {
  const users = readUsers();
  const old = username.toLowerCase();
  const rec = users[old];
  if (!rec) return { ok: false, error: "Account not found." };
  const name = next.trim();
  if (!USERNAME_RE.test(name)) return { ok: false, error: "Username must be 3 to 20 characters: letters, numbers, dot or underscore." };
  if (name === rec.name) return { ok: false, error: "That is already your username." };
  if ((await digest(rec.salt + password)) !== rec.hash) return { ok: false, error: "Wrong password." };
  if (name.toLowerCase() !== old && users[name.toLowerCase()]) return { ok: false, error: "That username is already taken. Choose another one." };
  delete users[old];
  users[name.toLowerCase()] = { ...rec, name };
  if (!writeUsers(users)) return { ok: false, error: "Could not save. Browser storage is unavailable." };
  setCurrent(name);
  return { ok: true, user: name };
}

/** Deletes the account record. The caller clears the saved briefs with clearUserData (storage.ts). */
export async function deleteAccount(username: string, password: string): Promise<AuthResult> {
  const users = readUsers();
  const rec = users[username.toLowerCase()];
  if (!rec) return { ok: false, error: "Account not found." };
  if ((await digest(rec.salt + password)) !== rec.hash) return { ok: false, error: "Wrong password." };
  delete users[username.toLowerCase()];
  if (!writeUsers(users)) return { ok: false, error: "Could not delete. Browser storage is unavailable." };
  setCurrent(null);
  return { ok: true, user: rec.name };
}

/**
 * Permanently deletes an authenticated Supabase account after password re-authentication
 * via `DELETE /api/account`. Clears local per-user storage and local session ONLY after
 * confirmed backend deletion.
 */
export async function deleteSupabaseAccount(username: string, password: string): Promise<AuthResult> {
  if (!password) {
    return { ok: false, error: "Enter your current password." };
  }
  if (RESERVED_DEMO_USERNAMES.has(username.trim().toLowerCase())) {
    return { ok: false, error: "Demo accounts cannot delete a Supabase account." };
  }

  const apiBase = (import.meta.env.VITE_API_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!apiBase) {
    return { ok: false, error: "Secure account deletion requires VITE_API_URL to be configured." };
  }

  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    const email = sessionData.session?.user?.email;
    const uid = sessionData.session?.user?.id;
    if (sessionErr || !email || !uid) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }

    const { data: verifyData, error: verifyErr } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (verifyErr) {
      const lower = verifyErr.message.toLowerCase();
      if (lower.includes("rate limit") || lower.includes("too many requests")) {
        return { ok: false, error: "Too many attempts. Please wait a moment and try again." };
      }
      return { ok: false, error: "Your current password is wrong." };
    }

    const accessToken = verifyData.session?.access_token;
    const verifiedUid = verifyData.user?.id ?? uid;
    if (!accessToken || !verifiedUid) {
      return { ok: false, error: "Your session has expired. Please sign in again." };
    }

    await flushCloudSaves();

    let res: Response;
    try {
      res = await fetch(`${apiBase}/api/account`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return {
        ok: false,
        error: "Could not reach the account deletion server. Your account has not been deleted.",
      };
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (res.status === 401) {
        return { ok: false, error: "Your session has expired. Please sign in again." };
      }
      if (res.status === 503) {
        return { ok: false, error: body.message || "Account deletion is not configured on the backend server." };
      }
      return {
        ok: false,
        error: body.message || "Could not delete your account. Your account and saved briefs are unchanged.",
      };
    }

    // Only clear per-user cached state AFTER backend confirms deletion.
    clearUserData(username);
    clearCloudUserCache(verifiedUid, username);
    setCurrent(null);

    try {
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      /* remote session already deleted; caller still resets React auth state */
    }

    return { ok: true, user: username };
  } catch {
    return {
      ok: false,
      error: "Could not complete account deletion. Your account and saved briefs are unchanged.",
    };
  }
}
