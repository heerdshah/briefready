import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { parseDeadline } from "../../lib/deadlines";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import type { HistoryItem } from "../../lib/storage";
import {
  calculateDeadlineSummary,
  calculateProductivitySummary,
  canGenerateWrapped,
  formatReadablePeriod,
  getCurrentYear,
  getMonthRange,
  getYearRange,
  MONTH_NAMES,
  validateCustomRange,
  type WrappedPeriod,
  type WrappedPeriodMode,
} from "../../lib/wrapped";
import DeadlineGamePage from "./DeadlineGamePage";
import PersonalFinalePage from "./PersonalFinalePage";
import ProductivitySummaryPage from "./ProductivitySummaryPage";

type Stage = "select" | "page1" | "page2" | "page3";

function OptionIndicator({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden
      className={`mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 transition-colors duration-200 ${
        selected
          ? "border-[color:var(--br-orange)] bg-[color:var(--br-orange)]/12"
          : "border-[color:var(--br-ink)]/25"
      }`}
    >
      <span
        className={`h-2 w-2 rounded-full bg-[color:var(--br-orange)] transition-transform duration-200 ${
          selected ? "scale-100" : "scale-0"
        }`}
      />
    </span>
  );
}

export default function WrappedExperience({
  user,
  briefs,
  loading = false,
  onExit,
}: {
  user: string;
  briefs: HistoryItem[];
  loading?: boolean;
  onExit: () => void;
}) {
  const reduced = useReducedMotion();
  const currentYear = useMemo(() => getCurrentYear(), []);
  const defaultMonth = useMemo(() => new Date().getMonth(), []);

  const [stage, setStage] = useState<Stage>("select");
  const [mode, setMode] = useState<WrappedPeriodMode | null>(null);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [monthIndex, setMonthIndex] = useState<number>(defaultMonth);
  const [confirmedPeriod, setConfirmedPeriod] = useState<WrappedPeriod | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);

  const customValidation = useMemo(
    () => validateCustomRange(customStart, customEnd),
    [customEnd, customStart],
  );

  const selectedPeriod: WrappedPeriod | null = useMemo(() => {
    if (mode === "custom") {
      return customValidation.valid ? customValidation.period : null;
    }
    if (mode === "month") {
      return getMonthRange(monthIndex, currentYear);
    }
    if (mode === "year") {
      return getYearRange(currentYear);
    }
    return null;
  }, [currentYear, customValidation, mode, monthIndex]);

  const customMessage = useMemo(() => {
    if (mode !== "custom") return null;
    if (!customValidation.valid && customValidation.error) return customValidation.error;
    if ((customStart && !customEnd) || (!customStart && customEnd)) {
      return "Select both a start date and an end date to continue.";
    }
    return null;
  }, [customEnd, customStart, customValidation, mode]);

  const reveal = (delay = 0) =>
    reduced
      ? { initial: { opacity: 1 }, animate: { opacity: 1 }, transition: { duration: 0 } }
      : {
          initial: { opacity: 0, y: 12, filter: "blur(3px)" },
          animate: { opacity: 1, y: 0, filter: "blur(0px)" },
          transition: { duration: DUR.slow, delay, ease: EASE_SMOOTH },
        };

  const summary = useMemo(
    () => (confirmedPeriod ? calculateProductivitySummary(briefs, confirmedPeriod) : null),
    [briefs, confirmedPeriod],
  );

  const deadlineSummary = useMemo(
    () => (confirmedPeriod ? calculateDeadlineSummary(briefs, confirmedPeriod, parseDeadline) : null),
    [briefs, confirmedPeriod],
  );

  const canGenerate = canGenerateWrapped(selectedPeriod, loading);

  const handleGenerate = () => {
    if (!selectedPeriod || loading) return;
    setConfirmedPeriod(selectedPeriod);
    setStage("page1");
  };

  return (
    <motion.section
      aria-label="BriefReady Wrapped"
      initial={reduced ? { opacity: 1 } : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0 }}
      transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
      className="br-wrapped-backdrop relative flex min-h-[calc(100vh-61px)] w-full flex-1 flex-col overflow-x-hidden"
    >
      <div className="mx-auto flex w-full max-w-[1060px] flex-1 flex-col px-5 pb-6 pt-4 sm:px-8 sm:pb-7 sm:pt-5 lg:px-10 lg:pb-8 lg:pt-6">
        {/* Top bar on story pages (on selection screen, Exit & user/year flank the hero heading) */}
        {stage !== "select" && (
          <motion.div
            {...reveal(0)}
            className="mb-3 flex flex-wrap items-center justify-between gap-3"
          >
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-2 rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)]/80 px-4 py-1.5 text-[13.5px] font-semibold text-[color:var(--br-ink)] transition-colors duration-150 hover:border-[rgba(var(--br-ink-rgb),0.3)] hover:bg-[color:var(--br-surface)]"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
              Exit Wrapped
            </button>

            <p className="text-[12.5px] font-semibold tracking-[0.08em] text-[color:var(--br-ink)]/55">
              {user} &middot; {currentYear}
            </p>
          </motion.div>
        )}

        <AnimatePresence mode="wait">
          {stage === "select" ? (
            <motion.div
              key="wrapped-select"
              initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
              className="my-auto flex w-full flex-col py-2 lg:py-3"
            >
              {/* 3-zone header: Exit Wrapped (left) · Main typography (center) · User & Year (right, lower & aligned with heading) */}
              <motion.div
                {...reveal(0)}
                className="grid gap-3.5 md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-start md:gap-7"
              >
                <div className="flex items-center justify-between md:block md:pt-1">
                  <button
                    type="button"
                    onClick={onExit}
                    className="inline-flex items-center gap-2 rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)]/80 px-4 py-1.5 text-[13.5px] font-semibold text-[color:var(--br-ink)] transition-colors duration-150 hover:border-[rgba(var(--br-ink-rgb),0.3)] hover:bg-[color:var(--br-surface)]"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M19 12H5M12 19l-7-7 7-7" />
                    </svg>
                    Exit Wrapped
                  </button>

                  <p className="text-[12.5px] font-semibold tracking-[0.08em] text-[color:var(--br-ink)]/55 md:hidden">
                    {user} &middot; {currentYear}
                  </p>
                </div>

                <div className="max-w-[640px]">
                  <motion.p
                    {...reveal(0.04)}
                    className="text-[11.5px] font-bold uppercase tracking-[0.18em] text-[color:var(--br-orange)]"
                  >
                    BriefReady Wrapped
                  </motion.p>
                  <motion.h1
                    {...reveal(0.1)}
                    className="br-display mt-2 text-[clamp(30px,3.8vw,46px)] font-bold leading-[1.03] text-[color:var(--br-ink)]"
                  >
                    Your BriefReady Wrapped
                  </motion.h1>
                  <motion.p
                    {...reveal(0.16)}
                    className="mt-2 max-w-[44ch] text-[15.5px] leading-relaxed text-[color:var(--br-ink)]/70 sm:text-[17px]"
                  >
                    Every brief tells a story. Let&rsquo;s see yours.
                  </motion.p>
                </div>

                <p className="hidden text-[12.5px] font-semibold tracking-[0.08em] text-[color:var(--br-ink)]/55 md:block md:self-center md:pt-4">
                  {user} &middot; {currentYear}
                </p>
              </motion.div>

              {/* Three reporting-period options */}
              <motion.div
                {...reveal(0.22)}
                role="radiogroup"
                aria-label="Choose a reporting period"
                className="mt-5 border-t border-[color:var(--br-line)] lg:mt-6"
              >
                {/* Option 1: Custom Date Range */}
                <div
                  className={`border-b border-[color:var(--br-line)] transition-colors duration-200 ${
                    mode === "custom" ? "bg-[color:var(--br-surface)]/70" : "hover:bg-[color:var(--br-surface)]/40"
                  }`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === "custom"}
                    onClick={() => setMode("custom")}
                    className="flex w-full items-start gap-4 px-4 py-3.5 text-left sm:px-5 sm:py-4"
                  >
                    <OptionIndicator selected={mode === "custom"} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="br-display text-[20px] font-bold sm:text-[22px]">
                          Custom Date Range
                        </span>
                        <span className="text-[12.5px] text-[color:var(--br-ink)]/55">
                          Any start &amp; end date
                        </span>
                      </div>
                      <p className="mt-0.5 text-[14px] text-[color:var(--br-ink)]/65">
                        Focus on a specific sprint, client milestone, or seasonal push.
                      </p>
                    </div>
                  </button>

                  <AnimatePresence initial={false}>
                    {mode === "custom" && (
                      <motion.div
                        key="panel-custom"
                        initial={reduced ? { opacity: 1 } : { height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                        transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
                        className="overflow-hidden"
                      >
                        <div className="px-4 pb-4 pl-[52px] sm:px-5 sm:pl-[56px]">
                          <div className="grid max-w-[460px] gap-4 sm:grid-cols-2">
                            <div>
                              <label htmlFor="wrapped-start" className="mb-1 block text-[11.5px] font-semibold uppercase tracking-[0.1em] text-[color:var(--br-ink)]/55">
                                Start date
                              </label>
                              <input
                                id="wrapped-start"
                                type="date"
                                value={customStart}
                                onChange={(e) => setCustomStart(e.target.value)}
                                className="w-full border-b-2 border-[color:var(--br-line)] bg-transparent pb-1.5 pt-0.5 text-[14.5px] font-semibold text-[color:var(--br-ink)] outline-none transition-colors focus:border-[color:var(--br-orange)]"
                              />
                            </div>
                            <div>
                              <label htmlFor="wrapped-end" className="mb-1 block text-[11.5px] font-semibold uppercase tracking-[0.1em] text-[color:var(--br-ink)]/55">
                                End date
                              </label>
                              <input
                                id="wrapped-end"
                                type="date"
                                value={customEnd}
                                onChange={(e) => setCustomEnd(e.target.value)}
                                className="w-full border-b-2 border-[color:var(--br-line)] bg-transparent pb-1.5 pt-0.5 text-[14.5px] font-semibold text-[color:var(--br-ink)] outline-none transition-colors focus:border-[color:var(--br-orange)]"
                              />
                            </div>
                          </div>

                          {customMessage && (
                            <p
                              role="alert"
                              className="mt-2 text-[13px] font-medium text-[color:var(--br-amber)]"
                            >
                              {customMessage}
                            </p>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Option 2: Select a Month */}
                <div
                  className={`border-b border-[color:var(--br-line)] transition-colors duration-200 ${
                    mode === "month" ? "bg-[color:var(--br-surface)]/70" : "hover:bg-[color:var(--br-surface)]/40"
                  }`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === "month"}
                    onClick={() => setMode("month")}
                    className="flex w-full items-start gap-4 px-4 py-3.5 text-left sm:px-5 sm:py-4"
                  >
                    <OptionIndicator selected={mode === "month"} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="br-display text-[20px] font-bold sm:text-[22px]">
                          Select a Month
                        </span>
                        <span className="text-[12.5px] text-[color:var(--br-ink)]/55">
                          {currentYear}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[14px] text-[color:var(--br-ink)]/65">
                        Walk through a single calendar month in {currentYear}.
                      </p>
                    </div>
                  </button>

                  <AnimatePresence initial={false}>
                    {mode === "month" && (
                      <motion.div
                        key="panel-month"
                        initial={reduced ? { opacity: 1 } : { height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                        transition={{ duration: reduced ? 0 : DUR.fast, ease: EASE_SMOOTH }}
                        className="overflow-hidden"
                      >
                        <div className="flex flex-wrap items-end gap-5 px-4 pb-4 pl-[52px] sm:px-5 sm:pl-[56px]">
                          <div className="min-w-[200px]">
                            <label htmlFor="wrapped-month" className="mb-1 block text-[11.5px] font-semibold uppercase tracking-[0.1em] text-[color:var(--br-ink)]/55">
                              Month ({currentYear})
                            </label>
                            <select
                              id="wrapped-month"
                              value={monthIndex}
                              onChange={(e) => setMonthIndex(Number(e.target.value))}
                              className="w-full border-b-2 border-[color:var(--br-line)] bg-transparent pb-1.5 pt-0.5 text-[15px] font-semibold text-[color:var(--br-ink)] outline-none transition-colors focus:border-[color:var(--br-orange)]"
                            >
                              {MONTH_NAMES.map((name, idx) => (
                                <option
                                  key={name}
                                  value={idx}
                                  className="bg-[color:var(--br-surface)] text-[color:var(--br-ink)]"
                                >
                                  {name} {currentYear}
                                </option>
                              ))}
                            </select>
                          </div>
                          <p className="pb-1 text-[13px] text-[color:var(--br-ink)]/60">
                            {formatReadablePeriod(
                              getMonthRange(monthIndex, currentYear).startDate,
                              getMonthRange(monthIndex, currentYear).endDate,
                            )}
                          </p>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Option 3: This Year */}
                <div
                  className={`border-b border-[color:var(--br-line)] transition-colors duration-200 ${
                    mode === "year" ? "bg-[color:var(--br-surface)]/70" : "hover:bg-[color:var(--br-surface)]/40"
                  }`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === "year"}
                    onClick={() => setMode("year")}
                    className="flex w-full items-start gap-4 px-4 py-3.5 text-left sm:px-5 sm:py-4"
                  >
                    <OptionIndicator selected={mode === "year"} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="br-display text-[20px] font-bold sm:text-[22px]">
                          This Year
                        </span>
                        <span className="text-[12.5px] text-[color:var(--br-ink)]/55">
                          1 Jan &ndash; 31 Dec {currentYear}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[14px] text-[color:var(--br-ink)]/65">
                        Capture everything across the full {currentYear} calendar year.
                      </p>
                    </div>
                  </button>
                </div>
              </motion.div>

              {/* Period summary & primary CTA */}
              <motion.div
                {...reveal(0.28)}
                className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between lg:mt-6"
              >
                <div className="min-h-[24px] space-y-1.5">
                  {selectedPeriod ? (
                    <p className="text-[14.5px] text-[color:var(--br-ink)]/75">
                      Selected period:{" "}
                      <span className="font-bold text-[color:var(--br-ink)]">
                        {formatReadablePeriod(selectedPeriod.startDate, selectedPeriod.endDate)}
                      </span>
                    </p>
                  ) : (
                    <p className="text-[14.5px] text-[color:var(--br-ink)]/50">
                      Choose one of the options above to unlock your Wrapped.
                    </p>
                  )}

                  {loading && (
                    <p
                      role="status"
                      aria-live="polite"
                      className="flex items-center gap-2 text-[13px] font-medium text-[color:var(--br-ink)]/65"
                    >
                      <span
                        aria-hidden
                        className={`h-2 w-2 rounded-full bg-[color:var(--br-orange)] ${reduced ? "" : "animate-pulse"}`}
                      />
                      Loading your brief history&hellip;
                    </p>
                  )}
                </div>

                <motion.button
                  type="button"
                  disabled={!canGenerate}
                  aria-busy={loading || undefined}
                  onClick={handleGenerate}
                  whileHover={!reduced && canGenerate ? { y: -1 } : undefined}
                  whileTap={!reduced && canGenerate ? { scale: 0.985 } : undefined}
                  transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
                  className="inline-flex shrink-0 items-center justify-center gap-2.5 rounded-full bg-[color:var(--br-ink)] px-7 py-3.5 text-[15.5px] font-semibold text-[color:var(--br-on-ink)] transition-opacity duration-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {loading ? (
                    <>
                      <span
                        aria-hidden
                        className={`h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent ${reduced ? "" : "animate-spin"}`}
                      />
                      <span>Loading briefs&hellip;</span>
                    </>
                  ) : (
                    <>
                      <span>Generate My Wrapped</span>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M5 12h14M13 6l6 6-6 6" />
                      </svg>
                    </>
                  )}
                </motion.button>
              </motion.div>
            </motion.div>
          ) : stage === "page1" && confirmedPeriod && summary ? (
            <ProductivitySummaryPage
              key="wrapped-page1"
              period={confirmedPeriod}
              summary={summary}
              onBack={() => setStage("select")}
              onNext={() => setStage("page2")}
            />
          ) : stage === "page2" && confirmedPeriod && deadlineSummary ? (
            <DeadlineGamePage
              key="wrapped-page2"
              period={confirmedPeriod}
              summary={deadlineSummary}
              onBack={() => setStage("page1")}
              onNext={() => setStage("page3")}
            />
          ) : (
            confirmedPeriod &&
            summary &&
            deadlineSummary && (
              <PersonalFinalePage
                key="wrapped-page3"
                user={user}
                period={confirmedPeriod}
                summary={summary}
                deadlineSummary={deadlineSummary}
                onBack={() => setStage("page2")}
                onReplay={() => setStage("select")}
                onExit={onExit}
              />
            )
          )}
        </AnimatePresence>
      </div>
    </motion.section>
  );
}
