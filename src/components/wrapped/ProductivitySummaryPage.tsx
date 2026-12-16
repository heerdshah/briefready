import { motion, useReducedMotion } from "framer-motion";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { formatReadablePeriod, type ProductivitySummary, type WrappedPeriod } from "../../lib/wrapped";
import { AnimatedScore } from "../workspace/AnimatedNumber";
import ProductivityDonut from "./ProductivityDonut";

export default function ProductivitySummaryPage({
  period,
  summary,
  onBack,
  onNext,
}: {
  period: WrappedPeriod;
  summary: ProductivitySummary;
  onBack: () => void;
  onNext: () => void;
}) {
  const reduced = !!useReducedMotion();

  const reveal = (delay = 0) =>
    reduced
      ? { initial: { opacity: 1 }, animate: { opacity: 1 }, transition: { duration: 0 } }
      : {
          initial: { opacity: 0, y: 12, filter: "blur(3px)" },
          animate: { opacity: 1, y: 0, filter: "blur(0px)" },
          transition: { duration: DUR.slow, delay, ease: EASE_SMOOTH },
        };

  const headline =
    summary.totalBriefs === 0
      ? "A quiet stretch on your brief list."
      : summary.completionRate === 100
        ? "Every single brief, seen through."
        : "Look at everything you set in motion.";

  const supporting =
    summary.totalBriefs === 0
      ? "No briefs were submitted during this window. You can step back to try another date range, or continue through your story."
      : summary.inProgressBriefs === 0
        ? `You finished all ${summary.completedBriefs} ${summary.completedBriefs === 1 ? "brief" : "briefs"} you submitted in this period.`
        : `Across ${summary.totalBriefs} ${summary.totalBriefs === 1 ? "brief" : "briefs"}, ${summary.completedBriefs} wrapped up and ${summary.inProgressBriefs} ${summary.inProgressBriefs === 1 ? "is" : "are"} still moving forward.`;

  return (
    <motion.div
      key="wrapped-page-1"
      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
      className="flex flex-1 flex-col justify-between py-2 sm:py-3"
    >
      {/* Story progress bar: Page 1 of 3 */}
      <motion.div {...reveal(0.02)} className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5" aria-hidden>
            <span className="h-1.5 w-8 rounded-full bg-[color:var(--br-orange)]" />
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
            <span className="h-1.5 w-5 rounded-full bg-[color:var(--br-line)]" />
          </div>
          <span className="text-[12px] font-bold uppercase tracking-[0.14em] text-[color:var(--br-ink)]/55">
            Page 1 of 3
          </span>
        </div>

        <span className="text-[13px] font-semibold text-[color:var(--br-ink)]/65">
          {formatReadablePeriod(period.startDate, period.endDate)}
        </span>
      </motion.div>

      {/* Main editorial composition */}
      <div className="my-auto grid items-center gap-7 py-4 lg:grid-cols-[1.18fr_0.82fr] lg:gap-12 lg:py-5">
        <div>
          <motion.p
            {...reveal(0.06)}
            className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[color:var(--br-orange)]"
          >
            Your Productivity Story
          </motion.p>

          <motion.h1
            {...reveal(0.12)}
            className="br-display mt-2 text-[clamp(30px,3.6vw,46px)] font-bold leading-[1.03] text-[color:var(--br-ink)]"
          >
            {headline}
          </motion.h1>

          <motion.p
            {...reveal(0.18)}
            className="mt-2.5 max-w-[46ch] text-[15.5px] leading-relaxed text-[color:var(--br-ink)]/70 sm:text-[16.5px]"
          >
            {supporting}
          </motion.p>

          {/* Hero statistic: Total Briefs */}
          <motion.div {...reveal(0.24)} className="mt-6">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-[color:var(--br-ink)]/50">
              Total briefs submitted
            </p>
            <div className="mt-1.5 flex items-baseline gap-4">
              <span className="br-display text-[clamp(44px,5vw,66px)] font-bold leading-none text-[color:var(--br-ink)]">
                <AnimatedScore value={summary.totalBriefs} suffix="" />
              </span>
              <span className="text-[15px] font-medium text-[color:var(--br-ink)]/65">
                {summary.totalBriefs === 1 ? "brief submitted" : "briefs submitted"}
              </span>
            </div>
          </motion.div>

          {/* Secondary typographic breakdown */}
          <motion.dl
            {...reveal(0.34)}
            className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[color:var(--br-line)] pt-5 sm:grid-cols-3"
          >
            <div>
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-green)]" aria-hidden />
                Completed
              </dt>
              <dd className="br-display mt-1.5 text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                <AnimatedScore value={summary.completedBriefs} suffix="" />
              </dd>
            </div>

            <div>
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-coral)]" aria-hidden />
                Still in progress
              </dt>
              <dd className="br-display mt-1.5 text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                <AnimatedScore value={summary.inProgressBriefs} suffix="" />
              </dd>
            </div>

            <div className="col-span-2 sm:col-span-1">
              <dt className="flex items-center gap-2 text-[12.5px] font-semibold text-[color:var(--br-ink)]/60">
                <span className="h-2 w-2 rounded-full bg-[color:var(--br-violet-deep)]" aria-hidden />
                Completion rate
              </dt>
              <dd className="br-display mt-1.5 text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                <AnimatedScore value={summary.completionRate} />
              </dd>
            </div>
          </motion.dl>
        </div>

        {/* Animated donut visual */}
        <motion.div
          {...reveal(0.3)}
          className="flex justify-center lg:justify-end"
        >
          <ProductivityDonut
            completed={summary.completedBriefs}
            inProgress={summary.inProgressBriefs}
            total={summary.totalBriefs}
            completionRate={summary.completionRate}
          />
        </motion.div>
      </div>

      {/* Bottom story navigation */}
      <motion.div
        {...reveal(0.42)}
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
