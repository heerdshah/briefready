/**
 * Tells the tab where a visitor created their account that the email link was clicked.
 *
 * Flow: sign up in tab A ("check your inbox"), click the link in the email, which opens tab B on this site.
 * Tab B reads the verification from its URL and announces it; tab A, which is waiting, shows the
 * "account verified" pop-up straight away and fills in the sign-in form. Works within one browser
 * (BroadcastChannel, with a localStorage event as fallback); a link opened on another device only shows
 * the pop-up there.
 */
const CHANNEL = "briefready-auth-verification";
const STORAGE_KEY = "br-verification-signal";
const AWAITING_KEY = "br-awaiting-verification"; // sessionStorage: scoped to the tab that signed up

export interface VerifiedSignal { email: string; at: number }

/** Remember, for this tab only, that it is waiting for `email` to be verified. */
export function markAwaitingVerification(email: string): void {
  try { sessionStorage.setItem(AWAITING_KEY, email.trim().toLowerCase()); } catch { /* storage disabled */ }
}

export function awaitingVerificationEmail(): string | null {
  try { return sessionStorage.getItem(AWAITING_KEY); } catch { return null; }
}

export function clearAwaitingVerification(): void {
  try { sessionStorage.removeItem(AWAITING_KEY); } catch { /* storage disabled */ }
}

/** Called by the tab opened from the email link. */
export function announceVerified(email: string): void {
  const signal: VerifiedSignal = { email: email.trim().toLowerCase(), at: Date.now() };
  try {
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage(signal);
    ch.close();
  } catch { /* BroadcastChannel unsupported: the storage event below still fires */ }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(signal));
    localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage disabled */ }
}

/** Subscribe to verifications announced by other tabs. Returns an unsubscribe function. */
export function onVerifiedElsewhere(cb: (signal: VerifiedSignal) => void): () => void {
  let last = 0;
  const deliver = (raw: unknown) => {
    const s = raw as Partial<VerifiedSignal> | null;
    if (!s || typeof s.at !== "number" || s.at === last) return;
    last = s.at;
    cb({ email: typeof s.email === "string" ? s.email : "", at: s.at });
  };
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(CHANNEL);
    ch.onmessage = (e) => deliver(e.data);
  } catch { ch = null; }
  const onStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY || !e.newValue) return;
    try { deliver(JSON.parse(e.newValue)); } catch { /* ignore malformed */ }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    ch?.close();
    window.removeEventListener("storage", onStorage);
  };
}
