import { AnimatePresence, motion } from "framer-motion";
import { useId, useState, type ReactNode } from "react";
import type { Source, Status } from "../../engine/types";
import { DUR, EASE_BOUNCE, EASE_SMOOTH, toastVariants } from "../../lib/motion";

export const ST: Record<Status, { label: string; color: string; soft: string }> = {
  confirmed: { label: "Confirmed", color: "var(--br-green)", soft: "rgba(78,138,91,0.14)" },
  unclear: { label: "Unclear", color: "var(--br-amber)", soft: "rgba(246,148,84,0.26)" },
  tbc: { label: "To be confirmed", color: "var(--br-violet-deep)", soft: "rgba(157,127,234,0.16)" },
};

export const SRC: Record<Source, string> = {
  message: "Client message", call: "Call note", reply: "Client reply", manual: "Verified by you", client: "Client confirmed",
};

export function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.96 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setOk(true);
          setTimeout(() => setOk(false), 1600);
        } catch {
          /* clipboard blocked */
        }
      }}
      className="inline-flex items-center gap-1.5 text-[13px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-orange)]"
    >
      <span className="t-icon-swap h-3.5 w-3.5" data-state={ok ? "b" : "a"} aria-hidden>
        <svg className="t-icon h-3.5 w-3.5 text-[color:var(--br-ink)]/60" data-icon="a" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
          <path d="M3.5 10.5H3a1.5 1.5 0 01-1.5-1.5V3A1.5 1.5 0 013 1.5h6A1.5 1.5 0 0110.5 3v.5" />
        </svg>
        <svg className="t-icon h-3.5 w-3.5 text-[color:var(--br-green)]" data-icon="b" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5l3.2 3.2L13 4.8" />
        </svg>
      </span>
      <span className={ok ? "text-[color:var(--br-green)] transition-colors duration-200" : "transition-colors duration-200"}>
        {ok ? "Copied" : label}
      </span>
    </motion.button>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; dot?: boolean }[]; value: T; onChange: (t: T) => void }) {
  const uid = useId();
  return (
    <div role="tablist" className="flex flex-wrap gap-x-6 gap-y-1 border-b border-[color:var(--br-line)]">
      {tabs.map((t) => {
        const selected = value === t.id;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(t.id)}
            className={`relative -mb-px pb-2.5 pt-1 text-[14px] font-semibold transition-colors duration-200 active:scale-[0.98] ${selected ? "text-[color:var(--br-ink)]" : "text-[color:var(--br-ink)]/50 hover:text-[color:var(--br-ink)]"
              }`}
          >
            <span className="relative z-10 inline-flex items-center">
              {t.label}
              <AnimatePresence>
                {t.dot && (
                  <motion.span
                    key="dot"
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0, opacity: 0 }}
                    transition={{ duration: DUR.fast, ease: EASE_BOUNCE }}
                    aria-hidden
                    className="ml-1.5 inline-block h-2 w-2 -translate-y-px rounded-full bg-[color:var(--br-orange)]"
                  />
                )}
              </AnimatePresence>
              {t.dot && <span className="sr-only"> (new notification)</span>}
            </span>
            {selected && (
              <motion.span
                layoutId={`tab-indicator-${uid}`}
                transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                aria-hidden
                className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[color:var(--br-orange)]"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function H({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-3 mt-8 first:mt-0">
      <h3 className="br-display text-[22px] font-bold">{children}</h3>
      {hint && <p className="mt-1.5 max-w-[60ch] text-[13.5px] leading-relaxed text-[color:var(--br-ink)]/65">{hint}</p>}
    </div>
  );
}

export function Chip({ children, onClick, on }: { children: ReactNode; onClick?: () => void; on?: boolean }) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.96 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      className={`rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors duration-150 ${on ? "border-[color:var(--br-ink)] bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)]" : "border-[color:var(--br-line)] bg-[color:var(--br-surface)] hover:border-[color:var(--br-orange)]"}`}
    >
      {children}
    </motion.button>
  );
}

export function Btn({ children, onClick, kind = "dark", disabled, busy }: { children: ReactNode; onClick?: () => void; kind?: "dark" | "text"; disabled?: boolean; busy?: boolean }) {
  return kind === "dark" ? (
    <motion.button
      type="button"
      disabled={disabled}
      whileHover={disabled ? undefined : { scale: 1.02 }}
      whileTap={disabled ? undefined : { scale: 0.97 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      onClick={onClick}
      className="inline-flex items-center gap-2 rounded-full bg-[color:var(--br-ink)] px-5 py-2.5 text-[13.5px] font-semibold text-[color:var(--br-on-ink)] transition-opacity duration-150 disabled:opacity-40"
    >
      {busy && (
        <span
          aria-hidden
          className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[color:var(--br-on-ink)]/30 border-t-[color:var(--br-on-ink)]"
        />
      )}
      {children}
    </motion.button>
  ) : (
    <motion.button
      type="button"
      disabled={disabled}
      whileTap={disabled ? undefined : { scale: 0.97 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      onClick={onClick}
      className="text-[13px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-orange)] disabled:opacity-40"
    >
      {children}
    </motion.button>
  );
}

export interface ToastData {
  id: number;
  title: string;
  detail?: string;
  tone: "green" | "amber" | "neutral";
}

export function Toast({ toast, onDismiss }: { toast: ToastData | null; onDismiss: () => void }) {
  const dotColor =
    toast?.tone === "green" ? "var(--br-green)" : toast?.tone === "amber" ? "var(--br-amber)" : "var(--br-ink)";

  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex max-w-[360px] flex-col items-end">
      <AnimatePresence mode="wait">
        {toast && (
          <motion.div
            key={toast.id}
            role="status"
            aria-live="polite"
            variants={toastVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/95 px-4 py-3 shadow-[0_10px_28px_-12px_rgba(var(--br-ink-rgb),0.22)] backdrop-blur-md"
          >
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: dotColor }} aria-hidden />
            <div className="min-w-0 flex-1 text-[13.5px] leading-snug">
              <p className="font-semibold text-[color:var(--br-ink)]">{toast.title}</p>
              {toast.detail && <p className="mt-0.5 text-[12.5px] text-[color:var(--br-ink)]/65">{toast.detail}</p>}
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss notification"
              className="rounded-full p-1 text-[color:var(--br-ink)]/45 transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.06)] hover:text-[color:var(--br-ink)]"
            >
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
                <path d="M3 3l8 8M11 3l-8 8" />
              </svg>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
