import { MotionConfig } from "framer-motion";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import Landing from "./components/Landing";
const AccountPage = lazy(() => import("./components/AccountPage"));
const Workspace = lazy(() => import("./components/workspace/Workspace"));
import {
  displayNameForSupabaseUser,
  getUser,
  signOut,
  signOutLocal,
  type AuthSession,
  type AuthSource,
  type SignOutResult,
} from "./lib/auth";
import VerificationDialog from "./components/VerificationDialog";
import { isSigningUp } from "./lib/auth";
import { supabase, verificationOutcome, type VerificationOutcome } from "./lib/supabase";
import { announceVerified, awaitingVerificationEmail, clearAwaitingVerification, onVerifiedElsewhere } from "./lib/verificationSignal";
import type { AuthChangeEvent, Session as SupabaseSession } from "@supabase/supabase-js";

type View = "home" | "workspace" | "account";
const read = (): View => {
  const h = window.location.hash;
  return h.startsWith("#/account") ? "account" : h.startsWith("#/workspace") ? "workspace" : "home";
};

export default function App() {
  const [view, setView] = useState<View>(read);
  const [auth, setAuth] = useState<AuthSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [seed, setSeed] = useState("");
  const [pending, setPending] = useState("");   // a pasted message waiting for the visitor to sign in
  const [authFocus, setAuthFocus] = useState(0); // bumps whenever something sends the visitor to the sign-in box
  const [verification, setVerification] = useState<VerificationOutcome | null>(verificationOutcome);
  const user = auth?.user ?? null;
  const [prefillEmail, setPrefillEmail] = useState(verificationOutcome?.status === "verified" ? verificationOutcome.email : "");

  // Opened from the email link: tell the tab where the account was created, so it can show the pop-up too.
  useEffect(() => {
    if (verificationOutcome?.status === "verified") announceVerified(verificationOutcome.email);
  }, []);

  // Account created and usable at once: show the pop-up here, then the sign-in form with the email filled in.
  useEffect(() => {
    const on = (e: Event) => {
      const { email = "", needsConfirmation = false } = (e as CustomEvent<{ email: string; needsConfirmation: boolean }>).detail ?? {};
      setPrefillEmail(email);
      setVerification({ status: "verified", email, where: "created", needsConfirmation });
    };
    window.addEventListener("br-account-created", on);
    return () => window.removeEventListener("br-account-created", on);
  }, []);

  // The tab that created the account: show "account verified" the moment the link is clicked in another tab.
  useEffect(() => onVerifiedElsewhere(({ email }) => {
    const waiting = awaitingVerificationEmail();
    if (!waiting || (email && email !== waiting)) return;
    clearAwaitingVerification();
    setPrefillEmail(email || waiting);
    setVerification({ status: "verified", email: email || waiting, where: "signup-tab" });
  }), []);

  useEffect(() => {
    const on = () => { setView(read()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  useEffect(() => {
    let active = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: SupabaseSession | null) => {
      if (!active || isSigningUp()) return;
      if (session?.user) {
        setAuth({ user: displayNameForSupabaseUser(session.user), source: "supabase" });
        return;
      }
      if (event === "SIGNED_OUT") {
        setAuth((prev) => (prev?.source === "demo" ? prev : null));
      }
    });

    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        if (!active) return;
        if (data.session?.user) {
          setAuth({ user: displayNameForSupabaseUser(data.session.user), source: "supabase" });
        } else {
          const demoUser = getUser();
          setAuth(demoUser ? { user: demoUser, source: "demo" } : null);
        }
      } catch {
        if (!active) return;
        const demoUser = getUser();
        setAuth(demoUser ? { user: demoUser, source: "demo" } : null);
      } finally {
        if (active) setAuthReady(true);
      }
    })();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // Signed out: only the landing page with the sign-in box is reachable (signing in is compulsory).
  // Signed in: the landing page is not reachable. "Home" is the workspace; to see the landing page again, sign out.
  useEffect(() => {
    if (!authReady) return;
    if (!user && view !== "home") {
      window.location.hash = "#/";
      setAuthFocus((n) => n + 1);
    } else if (user && view === "home") {
      window.location.replace("#/workspace");
    }
  }, [authReady, view, user]);

  const open = useCallback((brief: string) => {
    if (!user) {
      setPending(brief);
      setAuthFocus((n) => n + 1);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setSeed(brief);
    window.location.hash = "#/workspace";
  }, [user]);

  const authed = useCallback((name: string, source: AuthSource) => {
    setAuth({ user: name, source });
    setSeed(pending);
    setPending("");
    window.location.hash = "#/workspace";
  }, [pending]);

  const out = useCallback(async (): Promise<SignOutResult> => {
    if (auth?.source === "demo") {
      signOutLocal();
      setAuth(null);
      setSeed("");
      setPending("");
      window.location.hash = "#/";
      return { ok: true };
    }
    const res = await signOut();
    if (!res.ok) return res;
    setAuth(null);
    setSeed("");
    setPending("");
    window.location.hash = "#/";
    return { ok: true };
  }, [auth?.source]);

  const handleAccountDeleted = useCallback(() => {
    setAuth(null);
    setSeed("");
    setPending("");
    window.location.hash = "#/";
  }, []);

  // Home = the main workspace (the confirmed / unconfirmed brief view)
  const toWorkspace = useCallback(() => {
    if (window.location.hash.startsWith("#/workspace")) window.scrollTo({ top: 0, behavior: "smooth" });
    else window.location.hash = "#/workspace";
  }, []);
  const closeVerification = useCallback(() => setVerification(null), []);
  const continueToSignIn = useCallback(() => {
    setVerification(null);
    setAuthFocus((n) => n + 1); // opens the sign-in box
  }, []);
  const toAccount = useCallback(() => { window.location.hash = "#/account"; }, []);

  if (!authReady) {
    return (
      <div className="br-canvas grid min-h-screen place-items-center px-5" role="status" aria-live="polite">
        <div className="text-center">
          <p className="br-display text-[32px] font-bold">BriefReady</p>
          <p className="mt-2 text-[13.5px] text-[color:var(--br-ink)]/55">Restoring session...</p>
        </div>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <Suspense
        fallback={
          <div className="br-canvas grid min-h-screen place-items-center px-5" role="status" aria-live="polite">
            <p className="text-[13.5px] text-[color:var(--br-ink)]/55">Loading...</p>
          </div>
        }
      >
        {user && view === "account" ? (
          <AccountPage
            user={user}
            authSource={auth?.source ?? "demo"}
            onHome={toWorkspace}
            onWorkspace={toWorkspace}
            onSignOut={out}
            onAccountDeleted={handleAccountDeleted}
            onUserChanged={(name) => setAuth((prev) => (prev ? { ...prev, user: name } : prev))}
          />
        ) : user ? (
          <Workspace
            key={`${user}:${auth?.source ?? "demo"}`}
            user={user}
            authSource={auth?.source ?? "demo"}
            seed={seed}
            onSeedUsed={() => setSeed("")}
            onHome={toWorkspace}
            onAccount={toAccount}
          />
        ) : (
          <Landing onEnter={open} onAuthed={authed} authFocus={authFocus} prefillEmail={prefillEmail} />
        )}
      </Suspense>
      <VerificationDialog outcome={verification} onContinue={continueToSignIn} onClose={closeVerification} />
    </MotionConfig>
  );
}
