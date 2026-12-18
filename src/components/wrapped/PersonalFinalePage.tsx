import { motion, useReducedMotion, type Variants } from "framer-motion";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import {
  buildPersonalMessage,
  formatReadablePeriod,
  type DeadlineSummary,
  type PersonalMessageTone,
  type ProductivitySummary,
  type WrappedPeriod,
} from "../../lib/wrapped";

const TONE_ACCENT: Record<PersonalMessageTone, string> = {
  celebrate: "var(--br-green)",
  steady: "var(--br-violet-deep)",
  forward: "var(--br-orange)",
  quiet: "var(--br-coral)",
};

export default function PersonalFinalePage({
  user,
  period,
  summary,
  deadlineSummary,
  onBack,
  onReplay,
  onExit,
}: {
  user: string;
  period: WrappedPeriod;
  summary: ProductivitySummary;
  deadlineSummary: DeadlineSummary;
  onBack: () => void;
  onReplay: () => void;
  onExit: () => void;
}) {
  const reduced = !!useReducedMotion();
  const message = buildPersonalMessage(summary, deadlineSummary);
  const eligibleDeadlines = deadlineSummary.completedOnTime + deadlineSummary.completedLate;
  const accentColor = TONE_ACCENT[message.tone];

  const reveal = (delay = 0) =>
    reduced
      ? { initial: { opacity: 1 }, animate: { opacity: 1 }, transition: { duration: 0 } }
      : {
          initial: { opacity: 0, y: 12, filter: "blur(3px)" },
          animate: { opacity: 1, y: 0, filter: "blur(0px)" },
          transition: { duration: DUR.verySlow, delay, ease: EASE_SMOOTH },
        };

  const headlineContainerVariants: Variants = reduced
    ? { initial: {}, animate: {} }
    : {
        initial: {},
        animate: {
          transition: {
            staggerChildren: 0.16,
            delayChildren: 0.16,
          },
        },
      };

  const headlineLineVariants: Variants = reduced
    ? {
        initial: { opacity: 1, y: 0 },
        animate: { opacity: 1, y: 0, transition: { duration: 0 } },
      }
    : {
        initial: { opacity: 0, y: 12, filter: "blur(3px)" },
        animate: {
          opacity: 1,
          y: 0,
          filter: "blur(0px)",
          transition: { duration: DUR.verySlow, ease: EASE_SMOOTH },
        },
      };

  return (
    <motion.div
      key="wrapped-page-3"
      initial={reduced ? { opacity: 1 } : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
      className="relative flex flex-1 flex-col justify-between py-2 sm:py-3"
    >
      {/* Subtle atmospheric decorative arc behind the editorial focal point */}
      <motion.div
        aria-hidden
        initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={reduced ? { duration: 0 } : { duration: 0.85, ease: EASE_SMOOTH }}
        className="pointer-events-none absolute -right-12 top-1/2 -z-0 hidden h-[320px] w-[320px] -translate-y-1/2 sm:block lg:h-[360px] lg:w-[360px]"
      >
        <svg viewBox="0 0 380 380" fill="none" className="h-full w-full">
          <circle
            cx="210"
            cy="190"
            r="148"
            stroke={accentColor}
            strokeOpacity="0.16"
            strokeWidth="1.25"
            strokeDasharray="5 9"
          />
          <circle
            cx="210"
            cy="190"
            r="102"
            stroke="var(--br-violet)"
            strokeOpacity="0.14"
            strokeWidth="1"
          />
          <circle
            cx="210"
            cy="190"
            r="56"
            fill={accentColor}
            fillOpacity="0.06"
          />
        </svg>
      </motion.div>

      {/* Story progress bar: Page 3 of 3 */}
      <motion.div {...reveal(0.02)} className="relative z-10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5" aria-hidden>
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
            <span className="h-1.5 w-8 rounded-full bg-[color:var(--br-orange)]" />
          </div>
          <span className="text-[12px] font-bold uppercase tracking-[0.14em] text-[color:var(--br-ink)]/55">
            Page 3 of 3
          </span>
        </div>

        <span className="text-[13px] font-semibold text-[color:var(--br-ink)]/65">
          {formatReadablePeriod(period.startDate, period.endDate)}
        </span>
      </motion.div>

      {/* Main editorial closing composition */}
      <div className="relative z-10 my-auto max-w-[780px] py-4 lg:py-6">
        <motion.p
          {...reveal(0.08)}
          style={{ color: accentColor }}
          className="text-[12px] font-bold uppercase tracking-[0.2em]"
        >
          {message.eyebrow}
        </motion.p>

        <motion.h1
          variants={headlineContainerVariants}
          initial="initial"
          animate="animate"
          className="br-display mt-3 text-[clamp(32px,4.4vw,54px)] font-bold leading-[1.04] tracking-[-0.012em] text-[color:var(--br-ink)]"
        >
          {message.headlineLines.map((line, index) => (
            <motion.span
              key={line}
              variants={headlineLineVariants}
              className={`block ${index === 1 ? "text-[color:var(--br-ink)]/82" : ""}`}
            >
              {line}
            </motion.span>
          ))}
        </motion.h1>

        <motion.p
          {...reveal(0.46)}
          className="mt-4 max-w-[50ch] text-[16.5px] leading-relaxed text-[color:var(--br-ink)]/75 sm:text-[18px]"
        >
          {message.supporting}
        </motion.p>

        {/* Subtle typographic story recap strip (no boxed dashboard cards) */}
        <motion.div
          {...reveal(0.58)}
          className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2.5 border-t border-[color:var(--br-line)] pt-5 text-[13.5px] font-semibold text-[color:var(--br-ink)]/65"
        >
          <span>
            <strong className="font-bold text-[color:var(--br-ink)]">{summary.completedBriefs}</strong> of{" "}
            <strong className="font-bold text-[color:var(--br-ink)]">{summary.totalBriefs}</strong>{" "}
            {summary.totalBriefs === 1 ? "brief" : "briefs"} completed ({summary.completionRate}%)
          </span>

          <span aria-hidden className="text-[color:var(--br-ink)]/25">&middot;</span>

          {eligibleDeadlines > 0 ? (
            <span>
              <strong className="font-bold text-[color:var(--br-ink)]">{deadlineSummary.completedOnTime}</strong> of{" "}
              <strong className="font-bold text-[color:var(--br-ink)]">{eligibleDeadlines}</strong>{" "}
              deadlines met on time ({deadlineSummary.onTimeRate}%)
            </span>
          ) : (
            <span>
              {summary.totalBriefs === 0
                ? "Ready for your next chapter"
                : summary.inProgressBriefs === 0
                  ? "Every brief in History ticked done"
                  : `${summary.inProgressBriefs} still in progress`}
            </span>
          )}

          <span aria-hidden className="hidden text-[color:var(--br-ink)]/25 sm:inline">&middot;</span>
          <span className="hidden text-[color:var(--br-ink)]/50 sm:inline">{user}</span>
        </motion.div>
      </div>

      {/* Bottom finale navigation */}
      <motion.div
        {...reveal(0.7)}
        className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-t border-[color:var(--br-line)] pt-4 sm:pt-5"
      >
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-full border-2 border-[color:var(--br-ink)] px-6 py-2.5 text-[14.5px] font-semibold text-[color:var(--br-ink)] transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
          Back
        </button>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onReplay}
            className="inline-flex items-center gap-2 rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)]/80 px-5 py-2.5 text-[14px] font-semibold text-[color:var(--br-ink)]/80 transition-colors hover:border-[rgba(var(--br-ink-rgb),0.3)] hover:text-[color:var(--br-ink)]"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            Replay Wrapped
          </button>

          <motion.button
            type="button"
            onClick={onExit}
            whileHover={reduced ? undefined : { y: -1 }}
            whileTap={reduced ? undefined : { scale: 0.985 }}
            transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
            className="inline-flex items-center gap-3 rounded-full bg-[color:var(--br-ink)] px-7 py-3 text-[15px] font-semibold text-[color:var(--br-on-ink)] shadow-sm"
          >
            <span className="flex items-center gap-1" aria-hidden>
              <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--br-orange)]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--br-violet)]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--br-green)]" />
            </span>
            <span>Back to BriefReady</span>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </motion.button>
        </div>
      </motion.div>
    </motion.div>
  );
}
