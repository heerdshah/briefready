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
  const title = ok ? "Email address verified" : outcome?.status === "failed" && outcome.reason === "expired" ? "Verification link expired" : "Verification unsuccessful";
  const body = ok
    ? "Thank you. Your email address has been verified and your account is now active. You may sign in using the email address and password you registered with."
    : outcome?.status === "failed" && outcome.reason === "expired"
      ? "This verification link has expired or has already been used. If you have already verified your email, you may sign in. Otherwise, please create your account again to receive a new link."
      : "We were unable to verify your email address from this link. Please try the link again, or create your account again to receive a new one.";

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
              {ok ? "Continue to sign in →" : "Go to sign in →"}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
