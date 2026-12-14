import { MotionConfig } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import AccountPage from "./components/AccountPage";
import Landing from "./components/Landing";
import Workspace from "./components/workspace/Workspace";
import { getUser, signOut } from "./lib/auth";

type View = "home" | "workspace" | "account";
const read = (): View => {
  const h = window.location.hash;
  return h.startsWith("#/account") ? "account" : h.startsWith("#/workspace") ? "workspace" : "home";
};

export default function App() {
  const [view, setView] = useState<View>(read);
  const [user, setUser] = useState<string | null>(getUser);
  const [seed, setSeed] = useState("");
  const [pending, setPending] = useState("");   // a pasted message waiting for the visitor to sign in
  const [authFocus, setAuthFocus] = useState(0); // bumps whenever something sends the visitor to the sign-in box

  useEffect(() => {
    const on = () => { setView(read()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  // Signed out: only the landing page with the sign-in box is reachable (signing in is compulsory).
  // Signed in: the landing page is not reachable. "Home" is the workspace; to see the landing page again, sign out.
  useEffect(() => {
    if (!user && view !== "home") {
      window.location.hash = "#/";
      setAuthFocus((n) => n + 1);
    } else if (user && view === "home") {
      window.location.replace("#/workspace");
    }
  }, [view, user]);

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

  const authed = useCallback((name: string) => {
    setUser(name);
    setSeed(pending);
    setPending("");
    window.location.hash = "#/workspace";
  }, [pending]);

  const out = useCallback(() => {
    signOut();
    setUser(null);
    setSeed("");
    setPending("");
    window.location.hash = "#/";
  }, []);

  // Home = the main workspace (the confirmed / unconfirmed brief view)
  const toWorkspace = useCallback(() => {
    if (window.location.hash.startsWith("#/workspace")) window.scrollTo({ top: 0, behavior: "smooth" });
    else window.location.hash = "#/workspace";
  }, []);
  const toAccount = useCallback(() => { window.location.hash = "#/account"; }, []);

  return (
    <MotionConfig reducedMotion="user">
      {user && view === "account" ? (
        <AccountPage user={user} onHome={toWorkspace} onWorkspace={toWorkspace} onSignOut={out} onUserChanged={setUser} />
      ) : user ? (
        <Workspace key={user} user={user} seed={seed} onSeedUsed={() => setSeed("")} onHome={toWorkspace} onAccount={toAccount} />
      ) : (
        <Landing onEnter={open} onAuthed={authed} authFocus={authFocus} />
      )}
    </MotionConfig>
  );
}
