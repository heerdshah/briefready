import { motion, useReducedMotion } from "framer-motion";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { formatReadablePeriod, type DeadlineSummary, type WrappedPeriod } from "../../lib/wrapped";
import { AnimatedScore } from "../workspace/AnimatedNumber";
import DeadlineBarChart from "./DeadlineBarChart";

export default function DeadlineGamePage({
  period,
  summary,
  onBack,
  onNext,
}: {
  period: WrappedPeriod;
  summary: DeadlineSummary;
  onBack: () => void;
  onNext: () => void;
}) {
  const reduced = !!useReducedMotion();
  const eligible = summary.completedOnTime + summary.completedLate;

  const reveal = (delay = 0) =>
    reduced
      ? { initial: { opacity: 1 }, animate: { opacity: 1 }, transition: { duration: 0 } }
      : {
          initial: { opacity: 0, y: 12, filter: "blur(3px)" },
          animate: { opacity: 1, y: 0, filter: "blur(0px)" },
          transition: { duration: DUR.slow, delay, ease: EASE_SMOOTH },
        };

  const headline =
    eligible === 0
      ? summary.missingCompletionTimestamp > 0
        ? "Deadlines were detected, without finish timestamps."
        : summary.pending + summary.overdue > 0
          ? "Your deadline clock is already running."
          : "Not enough deadline data yet."
      : summary.onTimeRate === 100
        ? "Every deadline met, right on cue."
        : "Deadlines came and went. Here\u2019s how you did.";

  const supporting =
    eligible === 0
      ? summary.missingCompletionTimestamp > 0
        ? `${summary.missingCompletionTimestamp} completed ${summary.missingCompletionTimestamp === 1 ? "brief" : "briefs"} had a detected deadline, but completion times weren\u2019t recorded for older completions\u2014so no rate is estimated.`
        : summary.pending + summary.overdue > 0
          ? "There isn\u2019t any completed deadline timing data yet, though active briefs with detected deadlines are already being tracked below."
          : "There isn\u2019t enough recorded completion and detected deadline data in this reporting period yet."
      : summary.completedLate === 0
        ? `All ${summary.completedOnTime} deadline-tracked ${summary.completedOnTime === 1 ? "brief" : "briefs"} finished on or before ${summary.completedOnTime === 1 ? "its" : "their"} due date.`
        : `Across ${eligible} completed ${eligible === 1 ? "brief" : "briefs"} with a detected deadline and completion timestamp, ${summary.completedOnTime} finished on time and ${summary.completedLate} wrapped up late.`;

  return (
    <motion.div
      key="wrapped-page-2"
      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
      className="flex flex-1 flex-col justify-between py-2 sm:py-3"
    >
      {/* Story progress bar: Page 2 of 3 */}
      <motion.div {...reveal(0.02)} className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5" aria-hidden>
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
            <span className="h-1.5 w-8 rounded-full bg-[color:var(--br-orange)]" />
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
          </div>
          <span className="text-[12px] font-bold uppercase tracking-[0.14em] text-[color:var(--br-ink)]/55">
            Page 2 of 3
          </span>
        </div>

        <span className="text-[13px] font-semibold text-[color:var(--br-ink)]/65">
          {formatReadablePeriod(period.startDate, period.endDate)}
        </span>
      </motion.div>

      {/* Main editorial composition */}
      <div className="my-auto grid items-center gap-7 py-4 lg:grid-cols-[1.12fr_0.88fr] lg:gap-12 lg:py-5">
        <div>
          <motion.p
            {...reveal(0.06)}
            className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[color:var(--br-violet-deep)]"
          >
            Your Deadline Game
          </motion.p>

          <motion.h1
            {...reveal(0.12)}
            className="br-display mt-2 text-[clamp(30px,3.5vw,44px)] font-bold leading-[1.03] text-[color:var(--br-ink)]"
          >
            {headline}
          </motion.h1>

          <motion.p
            {...reveal(0.18)}
            className="mt-2.5 max-w-[46ch] text-[15.5px] leading-relaxed text-[color:var(--br-ink)]/70 sm:text-[16.5px]"
          >
            {supporting}
          </motion.p>

          {/* Hero statistic: On-time completion rate (or honest empty state when no eligible completions) */}
          <motion.div {...reveal(0.24)} className="mt-5">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-[color:var(--br-ink)]/50">
              On-time completion rate
            </p>
            {eligible > 0 ? (
              <div className="mt-1.5 flex items-baseline gap-4">
                <span className="br-display text-[clamp(44px,5vw,64px)] font-bold leading-none text-[color:var(--br-ink)]">
                  <AnimatedScore value={summary.onTimeRate} />
                </span>
                <span className="text-[15px] font-medium text-[color:var(--br-ink)]/65">
                  finished before deadline
                </span>
              </div>
            ) : (
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <span className="br-display text-[clamp(28px,3.4vw,40px)] font-bold leading-none text-[color:var(--br-ink)]/55">
                  No rate yet
                </span>
                <span className="text-[14px] font-medium text-[color:var(--br-ink)]/55">
                  needs a deadline &amp; completion time
                </span>
              </div>
            )}
          </motion.div>

          {/* Supporting typographic breakdown */}
          <motion.dl
            {...reveal(0.36)}
            className="mt-5 grid grid-cols-2 gap-x-8 gap-y-4 border-t border-[color:var(--br-line)] pt-4"
          >
            <div>
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-green)]" aria-hidden />
                Completed on time
              </dt>
              <dd className="br-display mt-1.5 text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                <AnimatedScore value={summary.completedOnTime} suffix="" />
              </dd>
            </div>

            <div>
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-amber)]" aria-hidden />
                Completed late
              </dt>
              <dd className="br-display mt-1.5 text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                <AnimatedScore value={summary.completedLate} suffix="" />
              </dd>
            </div>
          </motion.dl>

          {/* Supplementary incomplete deadline counts (excluded from on-time rate & chart) */}
          <motion.dl
            {...reveal(0.42)}
            className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-2 border-t border-[color:var(--br-line)]/70 pt-3.5"
          >
            <div className="flex items-baseline gap-2.5">
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-violet-deep)]" aria-hidden />
                Pending
              </dt>
              <dd className="br-display text-[20px] font-bold leading-none text-[color:var(--br-ink)]">
                <AnimatedScore value={summary.pending} suffix="" />
              </dd>
              <span className="text-[12px] text-[color:var(--br-ink)]/50">upcoming</span>
            </div>

            <div className="flex items-baseline gap-2.5">
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-coral)]" aria-hidden />
                Overdue
              </dt>
              <dd className="br-display text-[20px] font-bold leading-none text-[color:var(--br-ink)]">
                <AnimatedScore value={summary.overdue} suffix="" />
              </dd>
              <span className="text-[12px] text-[color:var(--br-ink)]/50">past deadline</span>
            </div>
          </motion.dl>
        </div>

        {/* Main visual feature: Animated vertical bar graph */}
        <motion.div
          initial={reduced ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={reduced ? { duration: 0 } : { duration: DUR.medium, delay: 0.18, ease: EASE_SMOOTH }}
          className="flex justify-center lg:justify-end"
        >
          <DeadlineBarChart
            completedOnTime={summary.completedOnTime}
            completedLate={summary.completedLate}
            missingCompletionTimestamp={summary.missingCompletionTimestamp}
          />
        </motion.div>
      </div>

      {/* Bottom story navigation */}
      <motion.div
        {...reveal(0.5)}
        className="flex flex-wrap items-center justify-between gap-4 border-t border-[color:var(--br-line)] pt-4 sm:pt-5"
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

        <motion.button
          type="button"
          onClick={onNext}
          whileHover={reduced ? undefined : { y: -1 }}
          whileTap={reduced ? undefined : { scale: 0.985 }}
          transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
          className="inline-flex items-center gap-2.5 rounded-full bg-[color:var(--br-ink)] px-7 py-3 text-[15px] font-semibold text-[color:var(--br-on-ink)]"
        >
          Next
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </motion.button>
      </motion.div>
    </motion.div>
  );
}
