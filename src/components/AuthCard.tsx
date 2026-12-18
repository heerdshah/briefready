import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { EMAIL_RE, MIN_PASSWORD, signIn, signInLocal, signUp, signUpLocal, USERNAME_RE, type AuthSource } from "../lib/auth";
import { DEMOS, seedDemo, type Demo } from "../lib/demo";
import { DUR, EASE_SMOOTH } from "../lib/motion";
import { markAwaitingVerification } from "../lib/verificationSignal";

type Mode = "signin" | "signup";

const field =
  "w-full rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/60 px-4 py-3 text-[15px] text-[color:var(--br-ink)] outline-none transition-colors duration-200 placeholder:text-[color:var(--br-ink)]/40 focus:border-[color:var(--br-orange)] focus:bg-[color:var(--br-surface)]";

function Eye({ off }: { off: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

/** Sign in / create account box. `focusKey` changes whenever something sends the visitor here (for example "Open workspace"). */
export default function AuthCard({ onSuccess, focusKey, prefillEmail = "" }: { onSuccess: (user: string, source: AuthSource) => void; focusKey: number; prefillEmail?: string }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState(prefillEmail);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [pulse, setPulse] = useState(false);
  const userRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);
  const signup = mode === "signup";

  useEffect(() => {
    if (!focusKey) return;
    // Returning from the verification link: if the email is already filled in, go straight to the password.
    (prefillEmail && !signup ? passRef.current : userRef.current ?? emailRef.current)?.focus({ preventScroll: true });
    setPulse(true);
    const id = setTimeout(() => setPulse(false), 1400);
    return () => clearTimeout(id);
  }, [focusKey]);

  // After verification (in this tab or another): switch to sign in with the registered email filled in.
  useEffect(() => {
    if (!prefillEmail) return;
    setMode("signin");
    setEmail(prefillEmail);
    setError("");
    setNotice("");
  }, [prefillEmail]);

  const switchMode = () => {
    setMode(signup ? "signin" : "signup");
    setError("");
    setNotice("");
    setPassword("");
    setConfirm("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");

    if (signup) {
      const name = username.trim();
      const mail = email.trim();
      if (!name || !mail || !password || !confirm) {
        setError("Please fill in all required fields.");
        return;
      }
      if (!USERNAME_RE.test(name)) {
        setError("Username must be 3 to 20 characters: letters, numbers, dot or underscore.");
        return;
      }
      if (!EMAIL_RE.test(mail)) {
        setError("Enter a valid email address.");
        return;
      }
      if (password.length < MIN_PASSWORD) {
        setError(`Password must be at least ${MIN_PASSWORD} characters.`);
        return;
      }
      if (password !== confirm) {
        setError("The two passwords do not match.");
        return;
      }

      setBusy(true);
      const res = await signUp(name, mail, password);
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setPassword("");
      setConfirm("");
      if (!res.needsConfirmation) {
        // Ready at once: App shows the "account created" pop-up and this form switches to sign in.
        window.dispatchEvent(new CustomEvent("br-account-created", { detail: { email: res.email } }));
        return;
      }
      markAwaitingVerification(res.email);
      setNotice(
        `A verification email has been sent to ${res.email}. Please open it and select the verification link. This page will update automatically once your email address is confirmed.`,
      );
      return;
    }

    const mail = email.trim();
    if (!mail || !password) {
      setError("Enter your email and password.");
      return;
    }
    if (!EMAIL_RE.test(mail)) {
      setError("Enter a valid email address.");
      return;
    }

    setBusy(true);
    const res = await signIn(mail, password);
    setBusy(false);
    if (res.ok) onSuccess(res.user, "supabase");
    else setError(res.error);
  };

  const demo = async (d: Demo) => {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    let res = await signInLocal(d.username, d.password);
    if (!res.ok) res = await signUpLocal(d.username, d.password);
    setBusy(false);
    if (res.ok) { seedDemo(d.username); onSuccess(res.user, "demo"); } else setError(res.error);
  };

  const ready = email.trim() !== "" && password !== "" && (!signup || (username.trim() !== "" && confirm !== ""));

  return (
    <motion.div
      id="auth-card"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0, boxShadow: pulse ? "0 0 0 4px rgba(242,100,48,0.28), 0 24px 60px -30px rgba(20,20,19,0.35)" : "0 1px 2px rgba(20,20,19,0.04), 0 24px 60px -34px rgba(20,20,19,0.3)" }}
      transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
      className="w-full max-w-[600px] rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-7 sm:p-10"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={mode}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
        >
          <h2 className="br-display text-[clamp(34px,4vw,44px)] font-bold">{signup ? "Create your account" : "Welcome"}</h2>
          <p className="mt-2.5 text-[15px] text-[color:var(--br-ink)]/65">
            {signup ? "Choose a username and password to save your briefs." : "Sign in to your account"}
          </p>
        </motion.div>
      </AnimatePresence>

      {!signup && (
        <div className="mt-6">
          <div className="grid gap-2.5 sm:grid-cols-2">
            {DEMOS.map((d) => (
              <motion.button
                key={d.username}
                type="button"
                onClick={() => demo(d)}
                disabled={busy}
                whileHover={{ scale: 1.015 }}
                whileTap={{ scale: 0.98 }}
                transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
                className="flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-[color:var(--br-line)] bg-[color:var(--br-surface)] px-3 py-2 text-[13px] font-semibold transition-colors duration-200 hover:border-[color:var(--br-orange)]"
              >
                <span className="grid h-5 w-5 place-items-center rounded-full text-[10.5px] font-bold text-white" style={{ background: d.color }} aria-hidden>
                  {d.label.charAt(0)}
                </span>
                Continue as {d.label}
              </motion.button>
            ))}
          </div>
          <div className="mt-4 flex items-center gap-3 text-[13px] text-[color:var(--br-ink)]/55" aria-hidden>
            <span className="h-px flex-1 border-t border-dashed border-[color:var(--br-line)]" />
            or
            <span className="h-px flex-1 border-t border-dashed border-[color:var(--br-line)]" />
          </div>
        </div>
      )}

      <form onSubmit={submit} className={`${signup ? "mt-7" : "mt-5"} space-y-5`} noValidate>
        {signup && (
          <div>
            <label htmlFor="br-user" className="text-[14px] font-semibold">
              Username <span className="text-[color:var(--br-orange)]">*</span>
            </label>
            <input
              id="br-user"
              ref={userRef}
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Choose a username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className={`${field} mt-2`}
            />
          </div>
        )}

        <div>
          <label htmlFor="br-email" className="text-[14px] font-semibold">
            Email <span className="text-[color:var(--br-orange)]">*</span>
          </label>
          <input
            id="br-email"
            ref={emailRef}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={signup ? "you@example.com" : "Enter your email"}
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            className={`${field} mt-2`}
          />
        </div>

        <div>
          <label htmlFor="br-pass" className="text-[14px] font-semibold">
            Password <span className="text-[color:var(--br-orange)]">*</span>
          </label>
          <div className="relative mt-2">
            <input
              id="br-pass"
              ref={passRef}
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={signup ? `Choose a password (at least ${MIN_PASSWORD} characters)` : "Enter your password"}
              autoComplete={signup ? "new-password" : "current-password"}
              className={`${field} pr-12`}
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? "Hide password" : "Show password"}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[color:var(--br-ink)]/60 transition-colors hover:text-[color:var(--br-ink)]"
            >
              <Eye off={!show} />
            </button>
          </div>
        </div>

        {signup && (
          <div>
            <label htmlFor="br-confirm" className="text-[14px] font-semibold">
              Confirm password <span className="text-[color:var(--br-orange)]">*</span>
            </label>
            <input
              id="br-confirm"
              type={show ? "text" : "password"}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Type the password again"
              autoComplete="new-password"
              className={`${field} mt-2`}
            />
          </div>
        )}

        <AnimatePresence>
          {notice && (
            <motion.p
              key="notice"
              role="status"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="rounded-lg bg-[rgba(78,138,91,0.12)] px-3.5 py-2.5 text-[13.5px] font-medium text-[color:var(--br-green)]"
            >
              {notice}
            </motion.p>
          )}
          {error && (
            <motion.p
              key="error"
              role="alert"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="rounded-lg bg-[rgba(185,116,27,0.12)] px-3.5 py-2.5 text-[13.5px] font-medium text-[color:var(--br-amber)]"
            >
              {error}
            </motion.p>
          )}
        </AnimatePresence>

        <motion.button
          type="submit"
          disabled={busy}
          whileHover={ready ? { scale: 1.015 } : undefined}
          whileTap={{ scale: 0.98 }}
          transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
          className={`w-full rounded-xl px-5 py-3.5 text-[15.5px] font-semibold transition-colors duration-200 ${
            ready ? "bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)]" : "bg-[color:var(--br-line)] text-[color:var(--br-ink)]"
          }`}
        >
          {busy ? "Please wait..." : signup ? "Create account →" : "Sign in →"}
        </motion.button>
      </form>

      <p className="mt-6 text-[14px] text-[color:var(--br-ink)]/70">
        {signup ? "Already have an account? " : "Don’t have an account? "}
        <button
          type="button"
          onClick={switchMode}
          className="font-semibold text-[color:var(--br-orange)] underline decoration-2 underline-offset-4 transition-opacity hover:opacity-80"
        >
          {signup ? "Sign in" : "Create now"}
        </button>
      </p>
      <p className="mt-3 text-[12.5px] leading-relaxed text-[color:var(--br-ink)]/50">Demo accounts are mock sign-ins for trying the prototype. Your account and saved briefs stay on this device.</p>
    </motion.div>
  );
}
