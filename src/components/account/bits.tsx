import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, type ReactNode } from "react";
import { DUR, EASE_SMOOTH } from "../../lib/motion";

type P = { className?: string };
const svg = (d: ReactNode) =>
  function Icon({ className }: P) {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
        {d}
      </svg>
    );
  };

export const IconSearch = svg(<><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4-4" /></>);
export const IconTrash = svg(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3" />);
export const IconPencil = svg(<path d="M4 20l4.2-1 10-10a2 2 0 000-2.8l-.4-.4a2 2 0 00-2.8 0l-10 10L4 20zM13.5 7.5l3 3" />);
export const IconCopy = svg(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 012-2h9" /></>);
export const IconExport = svg(<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14" />);
export const IconRestore = svg(<path d="M4 12a8 8 0 108-8 8.3 8.3 0 00-5.8 2.4L4 8.5M4 4v4.5h4.5" />);
export const IconHistory = svg(<><path d="M3.5 12a8.5 8.5 0 108.5-8.5A8.7 8.7 0 005.8 6M3.5 4v3h3" /><path d="M12 8v4.5l3 1.8" /></>);
export const IconActivity = svg(<path d="M3 12h4l2.5-7 5 14L17 12h4" />);
export const IconGear = svg(<><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></>);
export const IconBell = svg(<path d="M6 16V11a6 6 0 1112 0v5l1.6 2H4.4L6 16zM10 20.5a2 2 0 004 0" />);
export const IconWrapped = svg(<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />);
export const IconSignOut = svg(<path d="M10 4H6a2 2 0 00-2 2v12a2 2 0 002 2h4M15 8l4 4-4 4M19 12H9" />);
export const IconClose = svg(<path d="M6 6l12 12M18 6L6 18" />);

export function IconStar({ on, className }: { on: boolean; className?: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden className={className}>
      <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9 6.8 19.7l1-5.9L3.5 9.7l5.9-.8L12 3.5z" />
    </svg>
  );
}

/** Round icon-only button with a tooltip, used in the right-hand cluster of each brief. */
export function IconButton({ label, onClick, children, tone = "ink", pressed, expanded }: {
  label: string; onClick: () => void; children: ReactNode; tone?: "ink" | "danger" | "star"; pressed?: boolean; expanded?: boolean;
}) {
  const hover = tone === "danger" ? "hover:text-[color:var(--br-amber)]" : tone === "star" ? "hover:text-[color:var(--br-orange)]" : "hover:text-[color:var(--br-ink)]";
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      className={`grid h-9 w-9 place-items-center rounded-full transition-colors duration-150 hover:bg-[rgba(var(--br-ink-rgb),0.06)] ${hover} ${
        pressed ? "text-[color:var(--br-orange)]" : "text-[color:var(--br-ink)]/60"
      }`}
    >
      {children}
    </button>
  );
}

/** The one bordered pill style, shared by "Open in workspace", "Show messages" and the other page buttons. */
export const PILL =
  "rounded-full border-2 border-[color:var(--br-ink)] px-5 py-2 text-[14px] font-semibold transition-colors duration-150 hover:bg-[rgba(var(--br-ink-rgb),0.06)] disabled:cursor-not-allowed disabled:opacity-45";
export const PILL_SOLID =
  "rounded-full border-2 border-[color:var(--br-ink)] bg-[color:var(--br-ink)] px-5 py-2 text-[14px] font-semibold text-[color:var(--br-on-ink)] transition-transform duration-150 hover:scale-[1.03] disabled:cursor-not-allowed disabled:opacity-45";
export const FIELD =
  "w-full rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/60 px-4 py-2.5 text-[14.5px] text-[color:var(--br-ink)] outline-none transition-colors duration-200 placeholder:text-[color:var(--br-ink)]/40 focus:border-[color:var(--br-orange)]";
export const BOX = "rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-5 sm:p-8";

export interface Toast { id: number; msg: string; action?: { label: string; run: () => void } }

export function Toaster({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            role="status"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            className="pointer-events-auto flex items-center gap-4 rounded-full bg-[color:var(--br-ink)] py-2.5 pl-5 pr-3 text-[14px] font-medium text-[color:var(--br-on-ink)] shadow-[0_10px_28px_-12px_rgba(0,0,0,0.5)]"
          >
            <span>{toast.msg}</span>
            {toast.action && (
              <button type="button" onClick={() => { toast.action!.run(); onClose(); }} className="rounded-full px-2.5 py-1 font-bold underline underline-offset-4">
                {toast.action.label}
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Dismiss" className="grid h-7 w-7 place-items-center rounded-full opacity-70 hover:opacity-100">
              <IconClose className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Smooth "are you sure?" pop-up. Closes with Esc, the backdrop, or Cancel. */
export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onCancel }: {
  open: boolean; title: string; body: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", esc);
    const t = window.setTimeout(() => cancelRef.current?.focus(), 80);
    return () => { window.removeEventListener("keydown", esc); window.clearTimeout(t); };
  }, [open, onCancel]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="confirm"
          className="fixed inset-0 z-[60] grid place-items-center bg-[rgba(20,20,19,0.45)] px-5 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: EASE_SMOOTH }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
        >
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-t"
            aria-describedby="confirm-b"
            className="w-full max-w-[420px] rounded-3xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-6 shadow-[0_30px_70px_-20px_rgba(0,0,0,0.5)] sm:p-7"
            initial={{ opacity: 0, scale: 0.94, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={{ type: "spring", stiffness: 320, damping: 28 }}
          >
            <h3 id="confirm-t" className="br-display text-[22px] font-bold">{title}</h3>
            <p id="confirm-b" className="mt-2 text-[15px] leading-relaxed text-[color:var(--br-ink)]/70">{body}</p>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button ref={cancelRef} type="button" onClick={onCancel} className={PILL}>Cancel</button>
              <button
                type="button"
                onClick={onConfirm}
                className="rounded-full border-2 border-[color:var(--br-amber)] bg-[color:var(--br-amber)] px-5 py-2 text-[14px] font-semibold text-[color:var(--br-surface)] transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98]"
              >
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
