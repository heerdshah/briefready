import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef } from "react";
import type { Notice } from "../lib/deadlines";
import { DUR, EASE_SMOOTH } from "../lib/motion";

const TONE: Record<Notice["kind"], { label: string; dot: string; cls: string }> = {
  upcoming: { label: "Upcoming", dot: "#f26430", cls: "bg-[rgba(242,100,48,0.14)] text-[#b4501f]" },
  urgent: { label: "Urgent", dot: "#dc3c3c", cls: "bg-[rgba(220,60,60,0.14)] text-[#c23a3a]" },
  overdue: { label: "Overdue", dot: "#dc3c3c", cls: "bg-[rgba(220,60,60,0.14)] text-[#c23a3a]" },
};

export function noticeHeading(n: Notice) {
  return n.kind === "overdue" ? "Overdue brief deadline"
    : n.hoursLeft ? `Deadline in ${n.hoursLeft} hour${n.hoursLeft === 1 ? "" : "s"}`
    : n.kind === "urgent" ? "Brief deadline today"
    : "Brief deadline tomorrow";
}

function Toast({ n, onView, onClose }: { n: Notice; onView: () => void; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const id = window.setTimeout(() => close.current(), 8000);
    return () => window.clearTimeout(id);
  }, []);
  const t = TONE[n.kind];
  const text = n.item.session.messages[0]?.text ?? n.item.title;
  return (
    <motion.div
      layout="position"
      role="status"
      initial={{ opacity: 0, y: -10, x: 12 }}
      animate={{ opacity: 1, y: 0, x: 0 }}
      exit={{ opacity: 0, x: 24 }}
      transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
      className="pointer-events-auto w-[min(340px,calc(100vw-2rem))] rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-3.5 shadow-[0_18px_40px_-16px_rgba(0,0,0,0.4)]"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 text-[14px] font-bold">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.dot }} aria-hidden />
          <span className="truncate">{noticeHeading(n)}</span>
        </p>
        <button type="button" onClick={onClose} aria-label="Dismiss" className="-mr-1 -mt-1 grid h-6 w-6 shrink-0 place-items-center rounded-full opacity-60 hover:opacity-100">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <p className="mt-1.5 line-clamp-2 text-[13.5px] leading-snug text-[color:var(--br-ink)]/80">{text}</p>
      <div className="mt-2.5 flex items-center justify-between gap-3">
        <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-bold ${t.cls}`}>{t.label}</span>
        <button type="button" onClick={onView} className="text-[13.5px] font-semibold text-[color:var(--br-orange)] underline decoration-transparent decoration-2 underline-offset-[5px] transition-[text-decoration-color] hover:decoration-[color:var(--br-orange)]">
          View notifications
        </button>
      </div>
    </motion.div>
  );
}

/** Small cards that slide in near the top right of the page when a deadline needs attention, then leave on their own. */
export default function DeadlineToasts({ toasts, onDismiss, onView }: { toasts: Notice[]; onDismiss: (id: string) => void; onView: () => void }) {
  return (
    <div className="pointer-events-none fixed right-4 top-[68px] z-[60] flex flex-col items-end gap-2 sm:right-8" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((n) => (
          <Toast key={n.id} n={n} onClose={() => onDismiss(n.id)} onView={() => { onDismiss(n.id); onView(); }} />
        ))}
      </AnimatePresence>
    </div>
  );
}
