import { motion, useReducedMotion } from "framer-motion";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { computeDeadlineAxisScale } from "../../lib/wrapped";
import { AnimatedScore } from "../workspace/AnimatedNumber";

interface BarSpec {
  id: "on-time" | "late";
  label: string;
  count: number;
  colorVar: string;
  barDelay: number;
}

export default function DeadlineBarChart({
  completedOnTime,
  completedLate,
  missingCompletionTimestamp = 0,
}: {
  completedOnTime: number;
  completedLate: number;
  missingCompletionTimestamp?: number;
}) {
  const reduced = !!useReducedMotion();
  const { axisMax, ticks } = computeDeadlineAxisScale(completedOnTime, completedLate);
  const eligible = completedOnTime + completedLate;

  const bars: BarSpec[] = [
    {
      id: "on-time",
      label: "Completed on time",
      count: completedOnTime,
      colorVar: "var(--br-green)",
      barDelay: 0.34,
    },
    {
      id: "late",
      label: "Completed late",
      count: completedLate,
      colorVar: "var(--br-amber)",
      barDelay: 0.46,
    },
  ];

  const ariaLabel =
    eligible === 0
      ? "No briefs with both a detected deadline and completion timestamp in this reporting period"
      : `Vertical bar chart comparing ${completedOnTime} briefs completed on time and ${completedLate} briefs completed late`;

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className="w-full max-w-[460px] select-none"
    >
      {/* Top headroom guarantees value labels above 100%-tall bars never clip */}
      <div className="pt-10">
        <div className="grid grid-cols-[34px_1fr] items-end gap-x-3 sm:grid-cols-[40px_1fr] sm:gap-x-4">
          {/* Y-axis scale ticks */}
          <div className="relative h-[220px] sm:h-[260px]" aria-hidden>
            {ticks.map((tick) => {
              const bottomPct = (tick / axisMax) * 100;
              return (
                <span
                  key={tick}
                  style={{ bottom: `${bottomPct}%` }}
                  className="absolute right-0 translate-y-1/2 text-[11.5px] font-semibold tabular-nums text-[color:var(--br-ink)]/45"
                >
                  {tick}
                </span>
              );
            })}
          </div>

          {/* Plot canvas */}
          <div className="relative h-[220px] overflow-visible sm:h-[260px]">
            {/* Horizontal gridlines for positive ticks */}
            {ticks
              .filter((tick) => tick > 0)
              .map((tick) => {
                const bottomPct = (tick / axisMax) * 100;
                return (
                  <div
                    key={tick}
                    aria-hidden
                    style={{ bottom: `${bottomPct}%` }}
                    className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[rgba(var(--br-ink-rgb),0.12)]"
                  />
                );
              })}

            {/* Graceful empty state notice inside plot when both counts are 0 */}
            {eligible === 0 && (
              <motion.div
                initial={reduced ? { opacity: 1 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reduced ? { duration: 0 } : { duration: DUR.medium, delay: 0.36, ease: EASE_SMOOTH }}
                className="pointer-events-none absolute inset-x-4 top-8 flex flex-col items-center text-center"
              >
                <p className="text-[14px] font-semibold text-[color:var(--br-ink)]/70">
                  {missingCompletionTimestamp > 0
                    ? "Completion timing unavailable"
                    : "No deadline-eligible completions yet"}
                </p>
                <p className="mt-1 max-w-[32ch] text-[12.5px] leading-relaxed text-[color:var(--br-ink)]/50">
                  {missingCompletionTimestamp > 0
                    ? "Completed briefs don\u2019t record a completion timestamp yet, so timing isn\u2019t guessed."
                    : "Briefs without both a detected deadline and completion timestamp aren\u2019t scored."}
                </p>
              </motion.div>
            )}

            {/* Vertical bars anchored flush to the X-axis baseline */}
            <div className="relative z-10 grid h-full grid-cols-2 items-end gap-6 px-3 sm:gap-10 sm:px-7">
              {bars.map((bar) => {
                const heightPct = bar.count > 0 ? Math.min(100, (bar.count / axisMax) * 100) : 0;
                return (
                  <div
                    key={bar.id}
                    className="flex h-full flex-col items-center justify-end"
                  >
                    {/* Value readout rises cleanly above the growing bar */}
                    <motion.div
                      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={
                        reduced
                          ? { duration: 0 }
                          : { duration: DUR.medium, delay: bar.barDelay + 0.14, ease: EASE_SMOOTH }
                      }
                      className="mb-2.5 shrink-0 text-center"
                    >
                      <span className="br-display text-[28px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[32px]">
                        {bar.count > 0 ? <AnimatedScore value={bar.count} suffix="" /> : "0"}
                      </span>
                    </motion.div>

                    {bar.count > 0 ? (
                      <motion.div
                        initial={reduced ? { height: `${heightPct}%` } : { height: "0%" }}
                        animate={{ height: `${heightPct}%` }}
                        transition={
                          reduced
                            ? { duration: 0 }
                            : { duration: 0.78, delay: bar.barDelay, ease: EASE_SMOOTH }
                        }
                        style={{ backgroundColor: bar.colorVar }}
                        className="w-full max-w-[94px] shrink-0 rounded-t-[10px] opacity-92 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]"
                      />
                    ) : (
                      <motion.div
                        aria-hidden
                        initial={reduced ? { scaleX: 1 } : { scaleX: 0 }}
                        animate={{ scaleX: 1 }}
                        transition={
                          reduced
                            ? { duration: 0 }
                            : { duration: DUR.fast, delay: bar.barDelay, ease: EASE_SMOOTH }
                        }
                        style={{ backgroundColor: bar.colorVar }}
                        className="h-[3px] w-full max-w-[94px] shrink-0 origin-center rounded-t-full opacity-40"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* Distinct horizontal X-axis baseline */}
            <motion.div
              aria-hidden
              initial={reduced ? { scaleX: 1 } : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={reduced ? { duration: 0 } : { duration: 0.42, delay: 0.24, ease: EASE_SMOOTH }}
              className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[2px] origin-left bg-[rgba(var(--br-ink-rgb),0.32)]"
            />
          </div>
        </div>

        {/* Labels beneath each bar */}
        <motion.div
          initial={reduced ? { opacity: 1 } : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? { duration: 0 } : { duration: DUR.medium, delay: 0.48, ease: EASE_SMOOTH }}
          className="mt-3.5 grid grid-cols-[34px_1fr] gap-x-3 sm:grid-cols-[40px_1fr] sm:gap-x-4"
        >
          <div aria-hidden />
          <div className="grid grid-cols-2 gap-6 px-3 sm:gap-10 sm:px-7">
            {bars.map((bar) => (
              <div key={bar.id} className="flex flex-col items-center text-center">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold leading-snug text-[color:var(--br-ink)]/80 sm:text-[13.5px]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: bar.colorVar }}
                    aria-hidden
                  />
                  <span>{bar.label}</span>
                </span>
              </div>
            ))}
          </div>
        </motion.div>
      </div>
    </div>
  );
}
