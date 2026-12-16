import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { readiness } from "../../engine/analyze";
import type { Tool } from "../../engine/compose";
import { applyAlert, clientConfirmed, confirmField, dismissAlert, reopenField, setSuggestion, type ReconcileStage } from "../../engine/reconcile";
import { spansOf, type Alert, type ReplyReport, type Session, type Source } from "../../engine/types";
import { analyzeBrief, reconcileReply } from "../../lib/api";
import type { AuthSource } from "../../lib/auth";
import {
  alignMessageTimes,
  createCloudBriefId,
  fetchCurrentBriefCloud,
  saveBriefCloud,
  setCurrentBriefCloud,
} from "../../lib/cloudStorage";
import { loadCurrent, newId, saveCurrent, titleOf, upsertHistory } from "../../lib/storage";
import { parseDeadline } from "../../lib/deadlines";
import {
  classifyTaskDeadline,
  detectBrowserTimeZone,
  utcIsoToLocalParts,
} from "../../lib/reminderMath";
import {
  loadReminderData,
  type BriefTask,
  type ReminderPreferences,
  type TaskReminder,
} from "../../lib/reminders";
import TaskManager from "../tasks/TaskManager";
import { DUR, EASE_SMOOTH, modalBackdropVariants, modalSurfaceVariants, tabContentVariants } from "../../lib/motion";
import { AnimatedScore, SubtleNumber } from "./AnimatedNumber";
import BriefPane from "./BriefPane";
import ClarifyPane from "./ClarifyPane";
import DeliverPane from "./DeliverPane";
import FeasibilityPane from "./FeasibilityPane";
import SourcePane from "./SourcePane";
import Footer from "../Footer";
import Navbar, { NavPills } from "../Navbar";
import { useDraft } from "./MessageDraft";
import ToolsPane from "./ToolsPane";
import { Btn, ST, Tabs, Toast, type ToastData } from "./ui";

const EMPTY: Session = { messages: [], fields: [], alerts: [], suggestions: [], masked: [] };

type TabId = "brief" | "clarify" | "tools" | "feasibility" | "tasks" | "deliver";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STAGES = ["Paste", "Protect", "Analyze", "Audit", "Prioritize", "Clarify", "Update", "Finalize"];

function AlertCard({ a, onApply, onDismiss }: { a: Alert; onApply: () => void; onDismiss: () => void }) {
  return (
    <li className="border-t border-[color:var(--br-line)] py-4" role="alert">
      <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-amber)]">{a.kind === "feasibility" ? "FEASIBILITY" : a.kind === "drift" ? "SCOPE DRIFT" : "CONFLICT"}</p>
      <p className="br-display mt-1 text-[20px] font-bold">{a.title}</p>
      <p className="mt-1 max-w-[62ch] text-[14.5px] leading-relaxed">{a.detail}</p>
      {a.apply ? (
        <div className="mt-2 flex gap-5">
          <Btn kind="text" onClick={onApply}>{a.options[0]}</Btn>
          <Btn kind="text" onClick={onDismiss}>{a.options[1]}</Btn>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
          {a.options.map((o) => <span key={o} className="text-[13.5px] font-semibold">&bull; {o}</span>)}
          <Btn kind="text" onClick={onDismiss}>Dismiss</Btn>
        </div>
      )}
    </li>
  );
}

/** Compulsory yes/no question when the client changed an earlier answer. No close button, no Escape, no backdrop click. */
function ConflictModal({ a, onYes, onNo }: { a: Alert; onYes: () => void; onNo: () => void }) {
  const yes = useRef<HTMLButtonElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  useEffect(() => { yes.current?.focus(); }, [a.id]);
  const trap = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); return; }
    if (e.key === "Tab") { e.preventDefault(); (document.activeElement === yes.current ? no.current : yes.current)?.focus(); }
  };
  return (
    <motion.div
      variants={modalBackdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="fixed inset-0 z-[70] grid place-items-center bg-[rgba(var(--br-ink-rgb),0.5)] p-5 backdrop-blur-[2px]"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="cm-title"
      aria-describedby="cm-body"
      onKeyDown={trap}
    >
      <motion.div
        variants={modalSurfaceVariants}
        className="w-full max-w-[500px] rounded-2xl border border-[color:var(--br-amber)]/35 bg-[color:var(--br-cream)] p-7 shadow-2xl"
      >
        <p className="flex items-center gap-2 text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-amber)]">
          <span className="inline-block h-2 w-2 rounded-full bg-[color:var(--br-amber)]" aria-hidden />
          {a.kind === "drift" ? "SCOPE DRIFT" : "THE CLIENT CHANGED SOMETHING"}
        </p>
        <h3 id="cm-title" className="br-display mt-2 text-[30px] font-bold">Update it?</h3>
        <p id="cm-body" className="mt-3 text-[17px] leading-relaxed">{a.question ?? a.detail}</p>
        <div className="mt-7 flex flex-wrap gap-3">
          <motion.button
            ref={yes}
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
            onClick={onYes}
            className="rounded-full bg-[color:var(--br-ink)] px-6 py-3 text-[15px] font-semibold text-[color:var(--br-on-ink)]"
          >
            Yes, change it
          </motion.button>
          <motion.button
            ref={no}
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
            onClick={onNo}
            className="rounded-full border-2 border-[color:var(--br-ink)] px-6 py-3 text-[15px] font-semibold transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.04)]"
          >
            No, keep the old one
          </motion.button>
        </div>
        <p className="mt-4 text-[12.5px] text-[color:var(--br-ink)]/55">Yes uses the new value. No keeps the old one.</p>
      </motion.div>
    </motion.div>
  );
}

export default function Workspace({
  user,
  authSource = "demo",
  seed,
  onSeedUsed,
  onHome,
  onAccount,
}: {
  user: string;
  authSource?: AuthSource;
  seed: string;
  onSeedUsed: () => void;
  onHome: () => void;
  onAccount: () => void;
}) {
  const isCloud = authSource === "supabase";
  const saved = useRef(seed || isCloud ? null : loadCurrent(user));
  const briefId = useRef<string | null>(saved.current?.id ?? null);
  const [activeBriefId, setActiveBriefId] = useState<string | null>(saved.current?.id ?? null);
  const [session, setSession] = useState<Session | null>(() => saved.current?.session ?? null);
  const [hydrating, setHydrating] = useState<boolean>(() => isCloud && !seed);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [briefTasks, setBriefTasks] = useState<BriefTask[]>([]);
  const [remindersByTask, setRemindersByTask] = useState<Record<string, TaskReminder>>({});
  const [reminderPrefs, setReminderPrefs] = useState<ReminderPreferences>(() => ({
    emailRemindersEnabled: false,
    timezone: detectBrowserTimeZone(),
    defaultTiming: "auto",
    updatedAt: null,
  }));
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [replyStage, setReplyStage] = useState<ReconcileStage | null>(null);
  const [tab, setTab] = useState<TabId>("brief");
  const [active, setActive] = useState<string | null>(null);
  const [report, setReport] = useState<ReplyReport | null>(null);
  const [seenFeas, setSeenFeas] = useState("");
  const [analysisKey, setAnalysisKey] = useState(0);
  const [briefStagger, setBriefStagger] = useState(false);
  const [flashIds, setFlashIds] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<ToastData | null>(null);

  // Preserved across tab switches; reset when starting a new brief
  const [whatIfIds, setWhatIfIds] = useState<string[]>([]);
  const [deliverTool, setDeliverTool] = useState<Tool>("v0");
  const [deliverPrompt, setDeliverPrompt] = useState<string | null>(null);

  const started = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedSessionRef = useRef<Session | null>(null);
  const msgTimesRef = useRef<Record<string, number>>({});
  const briefMetaRef = useRef<{ title?: string; renamed: boolean }>({ renamed: false });
  const hydrationGenRef = useRef(0);
  const draft = useDraft(session);

  const showToast = useCallback((title: string, detail?: string, tone: ToastData["tone"] = "green") => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, title, detail, tone });
    toastTimer.current = setTimeout(() => setToast(null), 3800);
  }, []);

  // Load active cloud brief on mount for authenticated Supabase users.
  useEffect(() => {
    if (!isCloud || seed) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    const gen = ++hydrationGenRef.current;
    setHydrating(true);
    setCloudError(null);
    fetchCurrentBriefCloud(user).then((res) => {
      if (cancelled || hydrationGenRef.current !== gen) return;
      setHydrating(false);
      if (!res.ok) {
        setCloudError(res.error);
        return;
      }
      if (!res.data) return;
      briefId.current = res.data.id;
      setActiveBriefId(res.data.id);
      msgTimesRef.current = { ...(res.data.times ?? {}) };
      briefMetaRef.current = { title: res.data.title, renamed: !!res.data.renamed };
      hydratedSessionRef.current = res.data.session;
      setSession(res.data.session);
    });
    return () => {
      cancelled = true;
    };
  }, [isCloud, seed, user]);

  // Every change is saved to this account: the open brief, and its entry in the history list
  useEffect(() => {
    if (!isCloud) {
      if (!session) { saveCurrent(user, null, null); setActiveBriefId(null); return; }
      if (!briefId.current) briefId.current = newId();
      setActiveBriefId(briefId.current);
      saveCurrent(user, briefId.current, session);
      upsertHistory(user, briefId.current, session);
      return;
    }
    if (!session) return;
    if (hydratedSessionRef.current === session) return;
    hydratedSessionRef.current = null;
    if (!session.messages.length) return;
    if (!briefId.current) briefId.current = createCloudBriefId();
    const id = briefId.current;
    setActiveBriefId(id);
    const nextTimes = alignMessageTimes(msgTimesRef.current, session.messages, Date.now());
    msgTimesRef.current = nextTimes;
    const title = briefMetaRef.current.renamed && briefMetaRef.current.title
      ? briefMetaRef.current.title
      : titleOf(session);
    void saveBriefCloud(user, id, session, {
      title,
      renamed: briefMetaRef.current.renamed,
      messageTimes: nextTimes,
    }).then((res) => {
      if (!res.ok) {
        showToast("Could not save to cloud", res.error, "amber");
      } else {
        setCloudError(null);
      }
    });
  }, [isCloud, session, showToast, user]);

  useEffect(() => {
    if (!activeBriefId) {
      setBriefTasks([]);
      setRemindersByTask({});
      return;
    }
    let cancelled = false;
    setTasksLoading(true);
    setTasksError(null);
    loadReminderData(user, authSource, activeBriefId).then((res) => {
      if (cancelled) return;
      setTasksLoading(false);
      if (!res.ok) {
        setTasksError(res.error);
        return;
      }
      setBriefTasks(res.data.tasks);
      setReminderPrefs(res.data.preferences);
      setRemindersByTask(res.data.remindersByTask);
    });
    return () => {
      cancelled = true;
    };
  }, [activeBriefId, authSource, user]);

  const triggerFlash = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const tick = Date.now();
    setFlashIds((prev) => {
      const next = { ...prev };
      ids.forEach((id) => { next[id] = tick; });
      return next;
    });
  }, []);

  useEffect(() => {
    if (!briefStagger) return;
    const id = setTimeout(() => setBriefStagger(false), 450);
    return () => clearTimeout(id);
  }, [briefStagger]);

  const run = useCallback(async (text: string) => {
    const t = text.trim();
    if (!t) return;
    hydrationGenRef.current += 1;
    setHydrating(false);
    setCloudError(null);
    setReport(null);
    setTab("brief");
    setActive(null);
    setWhatIfIds([]);
    setDeliverPrompt(null);
    setSeenFeas("");
    setAnalyzeError(null);
    for (let i = 2; i <= 5; i++) { setStep(i); await sleep(280); }
    let next: Session;
    try {
      next = await analyzeBrief(t);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : String(err));
      setStep(null);
      return;
    }
    setAnalysisKey((k) => k + 1);
    setBriefStagger(true);
    briefId.current = null; // a new message is a new brief in the history
    setActiveBriefId(null);
    msgTimesRef.current = {};
    briefMetaRef.current = { renamed: false };
    hydratedSessionRef.current = null;
    setSession(next);
    setStep(null);
  }, []);

  useEffect(() => {
    if (seed && !started.current) { started.current = true; run(seed); onSeedUsed(); }
  }, [seed, run, onSeedUsed]);

  const pick = (id: string) => {
    if (id === active) { setActive(null); return; }
    setActive(id);
    const f = session?.fields.find((x) => x.id === id);
    const sp = f ? spansOf(f)[0] : undefined;
    if (sp) document.getElementById(`span-${sp.msgId}-${sp.start}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const fromMark = (id: string) => {
    const switching = tab !== "brief";
    setTab("brief");
    setActive(id);
    triggerFlash([id]);
    setTimeout(() => document.getElementById(`field-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), switching ? 240 : 60);
  };

  const mut = (fn: (s: Session) => Session) => setSession((s) => (s ? fn(s) : s));
  const confirm = (id: string, v: string, src: Source) => {
    mut((s) => confirmField(s, id, v, src));
    triggerFlash([id]);
  };
  const reopen = (id: string) => {
    mut((s) => reopenField(s, id));
    triggerFlash([id]);
  };

  const reply = async (text: string) => {
    if (!session) return;
    const prevStatuses = new Map(session.fields.map((f) => [f.id, f.status]));
    setStep(7);
    setReplyStage("reading");
    try {
      const r = await reconcileReply(session, text, setReplyStage);
      const changedIds = r.session.fields
        .filter((f) => {
          const prev = prevStatuses.get(f.id);
          return prev === undefined || (prev !== "confirmed" && f.status === "confirmed");
        })
        .map((f) => f.id);
      setSession(r.session);
      setReport(r.report);
      if (changedIds.length) triggerFlash(changedIds);

      if (r.report.conflicts > 0) {
        showToast(
          "Contradiction detected",
          `${r.report.conflicts} earlier answer${r.report.conflicts === 1 ? "" : "s"} changed. Review before updating.`,
          "amber",
        );
      } else if (r.report.details.length > 0) {
        showToast(
          "Brief updated",
          `${r.report.details.length} item${r.report.details.length === 1 ? "" : "s"} moved to Confirmed.`,
          "green",
        );
      } else {
        showToast("Reply reviewed", "No new items could be confirmed without guessing.", "neutral");
      }
    } finally {
      setReplyStage(null);
      setStep(null);
    }
  };

  const resetBrief = () => {
    hydrationGenRef.current += 1;
    setHydrating(false);
    setCloudError(null);
    briefId.current = null;
    setActiveBriefId(null);
    msgTimesRef.current = {};
    briefMetaRef.current = { renamed: false };
    hydratedSessionRef.current = null;
    setSession(null);
    setReport(null);
    setActive(null);
    setWhatIfIds([]);
    setDeliverPrompt(null);
    setToast(null);
    if (isCloud) {
      void setCurrentBriefCloud(user, null, null).then((res) => {
        if (!res.ok) showToast("Could not update active brief", res.error, "amber");
      });
    }
  };

  const r = session ? readiness(session) : null;
  const pending = session?.alerts.find((a) => a.apply);
  const feas = session ? session.alerts.filter((a) => a.kind === "feasibility") : [];
  const feasSig = feas.map((a) => a.id).join(",");
  const feasDot = feas.length > 0 && seenFeas !== feasSig;
  const urgentTaskDot = briefTasks.some((t) => {
    const u = classifyTaskDeadline(t);
    return u === "overdue" || u === "due_soon";
  });
  const suggestedTaskDeadline = (() => {
    const field = session?.fields.find((f) => f.key === "deadline" && f.value);
    if (!field?.value) return null;
    const saidAt = (field.span && msgTimesRef.current[field.span.msgId]) || Date.now();
    const parsed = parseDeadline(field.value, saidAt);
    const parts = parsed ? utcIsoToLocalParts(parsed.toISOString(), reminderPrefs.timezone) : null;
    return parts ? { ...parts, phrase: field.value } : null;
  })();
  useEffect(() => {
    if (tab === "feasibility" && feasSig !== "") setSeenFeas(feasSig);
  }, [tab, feasSig]);

  return (
    <div className="br-canvas flex min-h-screen flex-col">
      <AnimatePresence>
        {pending && (
          <ConflictModal
            key={pending.id}
            a={pending}
            onYes={() => {
              const targetId = pending.apply?.fieldId;
              mut((s) => applyAlert(s, pending));
              if (targetId) triggerFlash([targetId]);
              showToast("Answer updated", "The brief now uses the client's newer answer.", "green");
            }}
            onNo={() => {
              mut((s) => dismissAlert(s, pending.id));
              showToast("Earlier answer kept", "The original confirmed value remains unchanged.", "neutral");
            }}
          />
        )}
      </AnimatePresence>

      <Navbar onHome={onHome}>
        <NavPills user={user} current="brief" onBrief={session ? resetBrief : onHome} onUser={onAccount} />
      </Navbar>

      <div className="mx-auto grid w-full max-w-[1400px] gap-10 px-5 py-8 sm:px-8 lg:grid-cols-[minmax(300px,0.8fr)_1.4fr]">
        <motion.aside
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.fast, delay: 0.05, ease: EASE_SMOOTH }}
          className="lg:sticky lg:top-[84px] lg:max-h-[calc(100vh-108px)] lg:self-start lg:overflow-y-auto lg:pr-4"
        >
          {/* Phones: New brief sits above the client message box (the desktop copy stays at the top of the brief column) */}
          <div className="mb-3 flex justify-end sm:hidden">
            <button
              type="button"
              onClick={resetBrief}
              className="text-[14px] font-semibold underline decoration-transparent decoration-2 underline-offset-[6px] transition-[text-decoration-color] duration-200 active:decoration-[color:var(--br-orange)]"
            >
              New brief
            </button>
          </div>
          <SourcePane
            session={session}
            activeId={active}
            onPick={fromMark}
            onAnalyze={run}
            analyzeError={analyzeError}
            busy={step !== null}
            replyStage={replyStage}
            onReply={reply}
            report={report}
          />
        </motion.aside>

        <main className="min-w-0">
          <div className="-mt-2 mb-2 flex justify-end max-sm:hidden">
            <button
              type="button"
              onClick={resetBrief}
              className="text-[14px] font-semibold underline decoration-transparent decoration-2 underline-offset-[6px] transition-[text-decoration-color] duration-200 hover:decoration-[color:var(--br-orange)] focus-visible:decoration-[color:var(--br-orange)]"
            >
              New brief
            </button>
          </div>
          {!session && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: DUR.fast, delay: 0.1, ease: EASE_SMOOTH }}
            >
              {hydrating && step === null && (
                <p role="status" className="mb-4 text-[14px] text-[color:var(--br-ink)]/60">
                  Loading your saved brief...
                </p>
              )}
              {!hydrating && cloudError && step === null && (
                <p role="alert" className="mb-4 text-[14px] text-[color:var(--br-amber)]">
                  {cloudError}
                </p>
              )}
              {step !== null && (
                <p role="status" className="mb-4 text-[14px] text-[color:var(--br-ink)]/60">
                  <span className="t-think-shimmer font-semibold" data-text={`${STAGES[step - 1]}...`}>
                    {STAGES[step - 1]}...
                  </span>
                </p>
              )}
              <BriefPane session={EMPTY} activeId={null} onActivate={() => {}} onConfirm={() => {}} onReopen={() => {}} />
            </motion.div>
          )}

          {session && r && (
            <motion.div
              key={`ws-${analysisKey}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            >
              <motion.section
                aria-label="Scope readiness"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: DUR.fast, delay: 0.04, ease: EASE_SMOOTH }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="br-display text-[40px] font-bold">
                    <AnimatedScore key={`score-${analysisKey}`} value={r.pct} />
                    <AnimatePresence mode="wait">
                      <motion.span
                        key={r.label}
                        initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
                        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                        exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
                        transition={{ duration: DUR.quick, ease: "easeInOut" }}
                        className="ml-3 inline-block text-[17px] font-semibold text-[color:var(--br-ink)]/60"
                      >
                        {r.label}
                      </motion.span>
                    </AnimatePresence>
                  </p>
                  <p className="text-[13px] text-[color:var(--br-ink)]/60">
                    <span style={{ color: ST.confirmed.color }}><SubtleNumber value={r.confirmed} /> confirmed</span> &middot;{" "}
                    <span style={{ color: ST.unclear.color }}><SubtleNumber value={r.unclear} /> unclear</span> &middot;{" "}
                    <span style={{ color: ST.tbc.color }}><SubtleNumber value={r.tbc} /> to be confirmed</span>
                  </p>
                </div>
                <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-[color:var(--br-line)]" aria-hidden>
                  <motion.span
                    initial={{ width: "0%" }}
                    animate={{ width: `${(r.confirmed / r.total) * 100}%` }}
                    transition={{ duration: 0.65, ease: EASE_SMOOTH }}
                    style={{ background: ST.confirmed.color }}
                  />
                  <motion.span
                    initial={{ width: "0%" }}
                    animate={{ width: `${(r.unclear / r.total) * 100}%` }}
                    transition={{ duration: 0.65, delay: 0.04, ease: EASE_SMOOTH }}
                    style={{ background: "var(--br-coral)" }}
                  />
                </div>
              </motion.section>

              <motion.div
                className="mt-8"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: DUR.fast, delay: 0.12, ease: EASE_SMOOTH }}
              >
                {session.alerts.some((a) => !a.apply && a.kind !== "feasibility") && (
                  <ul className="mb-6">
                    {session.alerts.filter((a) => !a.apply && a.kind !== "feasibility").map((a) => (
                      <AlertCard key={a.id} a={a} onApply={() => mut((s) => applyAlert(s, a))} onDismiss={() => mut((s) => dismissAlert(s, a.id))} />
                    ))}
                  </ul>
                )}
                <Tabs<TabId>
                  tabs={[
                    { id: "brief", label: "Brief" },
                    { id: "clarify", label: "Clarify" },
                    { id: "tools", label: "Scope tools" },
                    { id: "feasibility", label: "Feasibility", dot: feasDot },
                    { id: "tasks", label: "Tasks", dot: urgentTaskDot },
                    { id: "deliver", label: "Deliver" },
                  ]}
                  value={tab}
                  onChange={setTab}
                />
                <div className="pt-6">
                  <AnimatePresence mode="wait">
                    {tab === "brief" && (
                      <motion.div key="tab-brief" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <BriefPane
                          session={session}
                          activeId={active}
                          onActivate={pick}
                          onConfirm={confirm}
                          onReopen={reopen}
                          staggerRows={briefStagger}
                          flashIds={flashIds}
                        />
                      </motion.div>
                    )}
                    {tab === "clarify" && (
                      <motion.div key="tab-clarify" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <ClarifyPane session={session} draft={draft} />
                      </motion.div>
                    )}
                    {tab === "tools" && (
                      <motion.div key="tab-tools" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <ToolsPane
                          session={session}
                          draft={draft}
                          whatIfs={whatIfIds}
                          onWhatIfsChange={setWhatIfIds}
                          onPropose={(id) => { mut((s) => setSuggestion(s, id, "proposed")); draft.setShowProposal(true); }}
                          onWithdraw={(id) => mut((s) => setSuggestion(s, id, "quarantined"))}
                          onClientConfirmed={(id) => {
                            const sg = session.suggestions.find((x) => x.id === id);
                            const f = sg ? session.fields.find((x) => x.key === sg.field) : undefined;
                            mut((s) => clientConfirmed(s, id));
                            if (f) triggerFlash([f.id]);
                            showToast("Confirmed into brief", "Client-approved suggestion moved to Confirmed.", "green");
                          }}
                        />
                      </motion.div>
                    )}
                    {tab === "feasibility" && (
                      <motion.div key="tab-feasibility" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <FeasibilityPane alerts={feas} onDismiss={(id) => mut((s) => dismissAlert(s, id))} />
                      </motion.div>
                    )}
                    {tab === "tasks" && activeBriefId && (
                      <motion.div key="tab-tasks" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <TaskManager
                          user={user}
                          authSource={authSource}
                          tasks={briefTasks}
                          preferences={reminderPrefs}
                          remindersByTask={remindersByTask}
                          projects={[
                            {
                              id: activeBriefId,
                              title:
                                briefMetaRef.current.renamed && briefMetaRef.current.title
                                  ? briefMetaRef.current.title
                                  : titleOf(session),
                            },
                          ]}
                          fixedProjectId={activeBriefId}
                          suggestedDeadline={suggestedTaskDeadline}
                          loading={tasksLoading}
                          error={tasksError}
                          onTasksChange={setBriefTasks}
                          onRemindersChange={setRemindersByTask}
                          onOpenSettings={onAccount}
                          notify={(msg) => showToast(msg, undefined, "neutral")}
                        />
                      </motion.div>
                    )}
                    {tab === "deliver" && (
                      <motion.div key="tab-deliver" variants={tabContentVariants} initial="initial" animate="animate" exit="exit">
                        <DeliverPane
                          session={session}
                          open={r.open}
                          tool={deliverTool}
                          onToolChange={setDeliverTool}
                          prompt={deliverPrompt}
                          onPromptChange={setDeliverPrompt}
                          onConfirm={confirm}
                          onReopen={reopen}
                          onGoClarify={() => setTab("clarify")}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            </motion.div>
          )}
        </main>
      </div>
      <Footer />
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
