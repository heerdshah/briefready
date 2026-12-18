import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef } from "react";
import type { VerificationOutcome } from "../lib/supabase";

/** Pop-up shown when a visitor returns from the email verification link. */
export default function VerificationDialog({
  outcome,
  onContinue,
  onClose,
}: {
  outcome: VerificationOutcome | null;
  onContinue: () => void;
  onClose: () => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!outcome) return;
    btn.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [outcome, onClose]);

  const ok = outcome?.status === "verified";
  const expired = outcome?.status === "failed" && outcome.reason === "expired";
  const created = ok && outcome.where === "created";
  const title = created ? "Your account has been created" : ok ? "Your account has been verified" : expired ? "This verification link has expired" : "We could not verify your email address";
  const body = created
    ? outcome.needsConfirmation
      ? "Welcome to BriefReady. Your account has been created successfully. Before your first sign-in, please confirm your email address using the message we have sent you; you may then sign in using the email address and password you have just registered with."
      : "Welcome to BriefReady. Your account has been created successfully and is ready to use. You may now sign in using the email address and password you have just registered with."
    : ok
    ? outcome.where === "signup-tab"
      ? "Your email address has been confirmed and your BriefReady account is now active. You may now sign in using the email address and password you registered with."
      : "Thank you for confirming your email address. Your BriefReady account is now active. You may sign in on this page, or return to the page where you created your account, using the email address and password you registered with."
    : expired
      ? "For your security, verification links can be used only once and are valid for a limited time. If you have already verified your email address, please sign in. Otherwise, register again to receive a new verification link."
      : "The verification link appears to be invalid or incomplete. Please open the most recent link from your inbox, or register again to receive a new one.";

  return (
    <AnimatePresence>
      {outcome && (
        <motion.div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(20,20,19,0.5)] px-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="br-verify-title"
            aria-describedby="br-verify-body"
            className="w-full max-w-[460px] rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-8 text-center sm:p-10"
            initial={{ opacity: 0, scale: 0.92, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: "spring", stiffness: 300, damping: 26 }}
          >
            <div
              className="mx-auto grid h-14 w-14 place-items-center rounded-full text-white"
              style={{ background: ok ? "var(--br-green)" : "var(--br-amber)" }}
              aria-hidden
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                {ok ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M12 7v6M12 17h.01" />}
              </svg>
            </div>
            <h2 id="br-verify-title" className="br-display mt-5 text-[28px] font-bold">{title}</h2>
            {ok && outcome.email && <p className="mt-1.5 text-[13.5px] font-semibold text-[color:var(--br-ink)]/60">{outcome.email}</p>}
            <p id="br-verify-body" className="mt-3 text-[15px] leading-relaxed text-[color:var(--br-ink)]/70">{body}</p>
            <button
              ref={btn}
              type="button"
              onClick={onContinue}
              className="mt-7 w-full rounded-xl bg-[color:var(--br-ink)] px-5 py-3.5 text-[15.5px] font-semibold text-[color:var(--br-on-ink)] transition-transform hover:scale-[1.015]"
            >
              {ok ? "Sign in to your account →" : "Go to sign in →"}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
