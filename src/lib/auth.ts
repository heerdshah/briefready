/**
 * Front-end-only accounts for the prototype.
 * Accounts live in this browser's localStorage. Passwords are salted and hashed (SHA-256), never stored as plain text.
 * To move to a real backend later, replace signUp / signIn / signOut / getUser with API calls; the rest of the app only uses these four.
 */

const USERS = "briefready:users:v1";
const CURRENT = "briefready:user:v1";

interface UserRec { name: string; salt: string; hash: string; created: number }
type UserMap = Record<string, UserRec>;
export type AuthResult = { ok: true; user: string } | { ok: false; error: string };

const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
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

export async function signUp(username: string, password: string): Promise<AuthResult> {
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

export async function signIn(username: string, password: string): Promise<AuthResult> {
  const name = username.trim();
  if (!name || !password) return { ok: false, error: "Enter your username and password." };
  const rec = readUsers()[name.toLowerCase()];
  if (!rec) return { ok: false, error: "No account with that username. Create one below." };
  if ((await digest(rec.salt + password)) !== rec.hash) return { ok: false, error: "Wrong password. Try again." };
  setCurrent(rec.name);
  return { ok: true, user: rec.name };
}

export const signOut = () => setCurrent(null);

/** Checks a password for the signed-in account without changing anything. */
export async function verifyPassword(username: string, password: string): Promise<boolean> {
  const rec = readUsers()[username.toLowerCase()];
  return !!rec && (await digest(rec.salt + password)) === rec.hash;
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
