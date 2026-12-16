import { motion, useReducedMotion } from "framer-motion";
import { EASE_SMOOTH } from "../../lib/motion";
import { AnimatedScore } from "../workspace/AnimatedNumber";

const SIZE = 260;
const CENTER = SIZE / 2;
const RADIUS = 96;
const STROKE_WIDTH = 22;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function ProductivityDonut({
  completed,
  inProgress,
  total,
  completionRate,
}: {
  completed: number;
  inProgress: number;
  total: number;
  completionRate: number;
}) {
  const reduced = !!useReducedMotion();
  const completedRatio = total > 0 ? completed / total : 0;
  const inProgressRatio = total > 0 ? inProgress / total : 0;
  const completedLength = completedRatio * CIRCUMFERENCE;
  const inProgressLength = inProgressRatio * CIRCUMFERENCE;
  const inProgressStartDeg = -90 + completedRatio * 360;

  const ariaLabel =
    total === 0
      ? "No briefs in this reporting period (0% completed)"
      : `${completionRate}% completion rate: ${completed} completed and ${inProgress} in progress out of ${total} briefs`;

  return (
    <div className="flex flex-col items-center">
      <div
        role="img"
        aria-label={ariaLabel}
        className="relative h-[230px] w-[230px] sm:h-[260px] sm:w-[260px]"
      >
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="h-full w-full overflow-visible">
          {total === 0 ? (
            <circle
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
              fill="none"
              stroke="rgba(var(--br-ink-rgb), 0.14)"
              strokeWidth={STROKE_WIDTH - 4}
              strokeDasharray="6 10"
            />
          ) : (
            <>
              <circle
                cx={CENTER}
                cy={CENTER}
                r={RADIUS}
                fill="none"
                stroke="rgba(var(--br-ink-rgb), 0.08)"
                strokeWidth={STROKE_WIDTH}
              />

              {inProgress > 0 && (
                <motion.circle
                  cx={CENTER}
                  cy={CENTER}
                  r={RADIUS}
                  fill="none"
                  stroke="var(--br-coral)"
                  strokeWidth={STROKE_WIDTH}
                  strokeLinecap={completed === 0 || inProgressLength >= STROKE_WIDTH ? "round" : "butt"}
                  strokeDasharray={`${inProgressLength} ${CIRCUMFERENCE}`}
                  transform={`rotate(${inProgressStartDeg} ${CENTER} ${CENTER})`}
                  initial={reduced ? false : { strokeDashoffset: inProgressLength, opacity: 0 }}
                  animate={{ strokeDashoffset: 0, opacity: 1 }}
                  transition={
                    reduced
                      ? { duration: 0 }
                      : {
                          strokeDashoffset: {
                            duration: 0.78,
                            delay: completed > 0 ? 0.58 : 0.28,
                            ease: EASE_SMOOTH,
                          },
                          opacity: {
                            duration: 0.14,
                            delay: completed > 0 ? 0.58 : 0.28,
                          },
                        }
                  }
                />
              )}

              {completed > 0 && (
                <motion.circle
                  cx={CENTER}
                  cy={CENTER}
                  r={RADIUS}
                  fill="none"
                  stroke="var(--br-green)"
                  strokeWidth={STROKE_WIDTH}
                  strokeLinecap={inProgress === 0 || completedLength >= STROKE_WIDTH ? "round" : "butt"}
                  strokeDasharray={`${completedLength} ${CIRCUMFERENCE}`}
                  transform={`rotate(-90 ${CENTER} ${CENTER})`}
                  initial={reduced ? false : { strokeDashoffset: completedLength, opacity: 0 }}
                  animate={{ strokeDashoffset: 0, opacity: 1 }}
                  transition={
                    reduced
                      ? { duration: 0 }
                      : {
                          strokeDashoffset: { duration: 0.86, delay: 0.28, ease: EASE_SMOOTH },
                          opacity: { duration: 0.14, delay: 0.28 },
                        }
                  }
                />
              )}
            </>
          )}
        </svg>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <p className="br-display text-[44px] font-bold leading-none text-[color:var(--br-ink)] sm:text-[52px]">
            <AnimatedScore value={completionRate} />
          </p>
          <p className="mt-1.5 text-[12.5px] font-semibold tracking-[0.06em] text-[color:var(--br-ink)]/55">
            {total === 0 ? "no briefs yet" : "completion rate"}
          </p>
        </div>
      </div>

      {total > 0 ? (
        <motion.div
          initial={reduced ? { opacity: 1 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduced ? 0 : 0.35, delay: reduced ? 0 : 0.52, ease: EASE_SMOOTH }}
          className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[13.5px] font-semibold"
        >
          <span className="inline-flex items-center gap-2 text-[color:var(--br-ink)]/80">
            <span className="h-2.5 w-2.5 rounded-full bg-[color:var(--br-green)]" aria-hidden />
            Completed ({completed})
          </span>
          <span className="inline-flex items-center gap-2 text-[color:var(--br-ink)]/80">
            <span className="h-2.5 w-2.5 rounded-full bg-[color:var(--br-coral)]" aria-hidden />
            In progress ({inProgress})
          </span>
        </motion.div>
      ) : (
        <motion.p
          initial={reduced ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduced ? 0 : 0.3, delay: reduced ? 0 : 0.25 }}
          className="mt-5 max-w-[34ch] text-center text-[14px] leading-relaxed text-[color:var(--br-ink)]/60"
        >
          There were no briefs submitted in this reporting period.
        </motion.p>
      )}
    </div>
  );
}
