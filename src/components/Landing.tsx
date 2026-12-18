import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import type { AuthSource } from "../lib/auth";
import HeroAnimation from "./HeroAnimation";
import Footer from "./Footer";
import Navbar, { MobileMenu, NavButton, NavLink } from "./Navbar";
import AuthCard from "./AuthCard";

const STEPS: [string, string][] = [
  ["Paste", "One raw message from WhatsApp, Slack or email. The original wording stays on screen the whole time."],
  ["Protect", "Phone numbers, emails and prices are masked in your browser before anything is analyzed."],
  ["Analyze", "Only what the client literally said is extracted, each item with its exact quote."],
  ["Audit", "Every phrase is checked against SMART criteria and a Hinglish lexicon. Vague words turn amber."],
  ["Prioritize", "A readiness score, timeline-versus-scope checks and scope-creep traps."],
  ["Clarify and simulate", "Clarification chips, a what-if simulator, and ready-to-send email and WhatsApp drafts."],
  ["Update", "Paste only the client's reply. Answers move to Confirmed and contradictions are flagged."],
  ["Finalize and export", "A verified brief, a Who-provides-what matrix, a Definition of Done and a gated build prompt."],
];

const h2 = "br-display text-[clamp(34px,5.2vw,60px)] font-bold";

export default function Landing({
  onEnter,
  onAuthed,
  authFocus,
  prefillEmail = "",
}: {
  onEnter: (brief: string) => void;
  onAuthed: (user: string, source: AuthSource) => void;
  authFocus: number;
  prefillEmail?: string;
}) {
  const [authOpen, setAuthOpen] = useState(false);
  // Anything that sends a visitor to sign in ("Explore workspace", "Open workspace") bumps authFocus and pops the box up.
  useEffect(() => { if (authFocus > 0) setAuthOpen(true); }, [authFocus]);
  useEffect(() => {
    if (!authOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAuthOpen(false); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [authOpen]);

  const toTop = () => window.scrollTo({ top: 0, behavior: "smooth" });
  const toHow = () => document.getElementById("how")?.scrollIntoView({ behavior: "smooth" });

  return (
    <div className="br-canvas flex min-h-screen flex-col">
      <Navbar onHome={toTop}>
        <div className="hidden items-center gap-5 sm:flex">
          <NavLink onClick={toHow}>How it works</NavLink>
          <NavButton onClick={() => onEnter("")}>Open workspace</NavButton>
        </div>
        <MobileMenu items={[{ label: "How it works", onClick: toHow }, { label: "Open workspace", onClick: () => onEnter(""), primary: true }]} />
      </Navbar>

      {/* Hero: the full-size opening animation. The soft gradient at the bottom tells visitors there is more below. */}
      <section className="relative">
        <HeroAnimation onEnter={onEnter} />
        <div aria-hidden className="br-hero-fade pointer-events-none absolute inset-x-0 bottom-0 h-44" />
      </section>

      <main>
        <div className="br-how-flow">
        <section id="how" className="mx-auto w-full max-w-[1080px] scroll-mt-20 px-6 pb-24 pt-14 sm:pb-28 sm:pt-16">
          <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-orange)]">HOW IT WORKS</p>
          <h2 className={`${h2} mt-4 max-w-[18ch]`}>Eight steps from message to verified brief<span className="text-[color:var(--br-orange)]">.</span></h2>
          <ol className="mt-12 grid gap-x-12 sm:grid-cols-2">
            {STEPS.map(([t, d], i) => (
              <li key={t} className="flex gap-5 border-t border-[color:var(--br-line)] py-6">
                <span className="br-display w-9 shrink-0 text-[26px] font-bold" style={{ color: i % 2 ? "var(--br-violet)" : "var(--br-orange)" }}>{String(i + 1).padStart(2, "0")}</span>
                <div>
                  <p className="text-[18px] font-bold">{t}</p>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[color:var(--br-ink)]/70">{d}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        </div>

        <section className="mx-auto flex w-full max-w-[1080px] flex-col items-start px-6 pb-28 pt-8">
          <h2 className={`${h2} max-w-[18ch]`}>Paste a message. See what is actually confirmed<span className="text-[color:var(--br-orange)]">.</span></h2>
          <button type="button" onClick={() => onEnter("")} className="mt-10 rounded-full bg-[color:var(--br-ink)] px-7 py-3.5 text-[15px] font-semibold text-[color:var(--br-on-ink)] transition-transform hover:scale-[1.03]">
            Open the workspace
          </button>
        </section>
      </main>

      <Footer />

      {/* Sign-in pop-up */}
      <AnimatePresence>
        {authOpen && (
          <motion.div
            key="auth-overlay"
            className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgba(20,20,19,0.45)] px-4 py-10 backdrop-blur-sm sm:items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            onMouseDown={(e) => { if (e.target === e.currentTarget) setAuthOpen(false); }}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Sign in to BriefReady"
              className="relative w-full max-w-[600px]"
              initial={{ opacity: 0, scale: 0.92, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              transition={{ type: "spring", stiffness: 300, damping: 26 }}
            >
              <AuthCard onSuccess={onAuthed} focusKey={authFocus} prefillEmail={prefillEmail} />
              <button
                type="button"
                onClick={() => setAuthOpen(false)}
                aria-label="Close sign in"
                className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-[color:var(--br-ink)]/60 transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.07)] hover:text-[color:var(--br-ink)] sm:right-6 sm:top-6"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
