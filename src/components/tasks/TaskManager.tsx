import { AnimatePresence, motion } from "framer-motion";
import { useMemo, useState, type FormEvent } from "react";
import type { AuthSource } from "../../lib/auth";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import {
  classifyTaskDeadline,
  formatDeadlineInZone,
  POLICY_LABELS,
  utcIsoToLocalParts,
  type DefaultReminderTiming,
} from "../../lib/reminderMath";
import {
  createTask,
  deleteTask,
  toggleTaskComplete,
  updateTask,
  type BriefTask,
  type ReminderPreferences,
  type TaskReminder,
} from "../../lib/reminders";
import { FIELD, PILL, PILL_SOLID } from "../account/bits";

export interface BriefOption {
  id: string;
  title: string;
}

type FilterKind = "all" | "overdue" | "due_soon" | "upcoming" | "completed";

const URGENCY_BADGE: Record<ReturnType<typeof classifyTaskDeadline>, { label: string; cls: string }> = {
  overdue: { label: "Overdue", cls: "bg-[rgba(220,60,60,0.14)] text-[#c23a3a]" },
  due_soon: { label: "Due soon", cls: "bg-[rgba(242,100,48,0.14)] text-[#b4501f]" },
  upcoming: { label: "Upcoming", cls: "bg-[rgba(157,127,234,0.16)] text-[color:var(--br-violet-deep)]" },
  completed: { label: "Completed", cls: "bg-[rgba(78,138,91,0.14)] text-[color:var(--br-green)]" },
  no_deadline: { label: "No deadline", cls: "bg-[rgba(var(--br-ink-rgb),0.08)] text-[color:var(--br-ink)]/65" },
};

function reminderSummary(
  task: BriefTask,
  reminder: TaskReminder | undefined,
  prefs: ReminderPreferences,
  isCloud: boolean,
): string {
  if (task.completedAt) {
    return reminder?.status === "cancelled" ? "Email reminder cancelled (completed)" : "Task completed";
  }
  if (!task.deadlineAt) return "Set a deadline to enable reminders";
  const urgency = classifyTaskDeadline(task);
  if (urgency === "overdue") {
    if (reminder?.status === "sent" && reminder.sentAt) {
      return `Reminder sent ${formatDeadlineInZone(reminder.sentAt, reminder.timezone)}`;
    }
    if (reminder?.status === "skipped") return "Deadline passed · email skipped (account email unavailable)";
    if (reminder?.status === "failed") return "Deadline passed · email delivery failed";
    if (reminder?.status === "processing") return "Deadline passed · sending email reminder...";
    if (reminder?.status === "scheduled") return "Deadline passed · email reminder still scheduled";
    return "Deadline passed";
  }
  if (!isCloud) {
    return prefs.emailRemindersEnabled
      ? "Local demo reminder preview (no email sent in demo mode)"
      : "Email reminders off";
  }
  if (!prefs.emailRemindersEnabled) {
    return "Email reminders paused in Settings";
  }
  if (!reminder) {
    return task.reminderAt
      ? `Target reminder ${formatDeadlineInZone(task.reminderAt, task.timezone || prefs.timezone)} (sync pending)`
      : "No email scheduled";
  }
  if (reminder.status === "scheduled") {
    return `Email scheduled for ${formatDeadlineInZone(reminder.reminderAt, reminder.timezone)}`;
  }
  if (reminder.status === "processing") {
    return "Sending email reminder...";
  }
  if (reminder.status === "sent") {
    return `Email sent${reminder.sentAt ? ` · ${formatDeadlineInZone(reminder.sentAt, reminder.timezone)}` : ""}`;
  }
  if (reminder.status === "failed") {
    return reminder.nextAttemptAt
      ? `Delivery failed · retrying ${formatDeadlineInZone(reminder.nextAttemptAt, reminder.timezone)}`
      : "Email delivery failed";
  }
  if (reminder.status === "skipped") {
    return "Email skipped (account email unavailable)";
  }
  return "Email reminder cancelled";
}

export default function TaskManager({
  user,
  authSource,
  tasks,
  preferences,
  remindersByTask,
  projects,
  fixedProjectId,
  suggestedDeadline,
  loading = false,
  error = null,
  onTasksChange,
  onRemindersChange,
  onOpenProject,
  onOpenSettings,
  notify,
}: {
  user: string;
  authSource: AuthSource;
  tasks: BriefTask[];
  preferences: ReminderPreferences;
  remindersByTask: Record<string, TaskReminder>;
  projects: BriefOption[];
  fixedProjectId?: string;
  suggestedDeadline?: { date: string; time: string; phrase: string } | null;
  loading?: boolean;
  error?: string | null;
  onTasksChange: (updater: (prev: BriefTask[]) => BriefTask[]) => void;
  onRemindersChange: (updater: (prev: Record<string, TaskReminder>) => Record<string, TaskReminder>) => void;
  onOpenProject?: (projectId: string) => void;
  onOpenSettings?: () => void;
  notify: (msg: string) => void;
}) {
  const isCloud = authSource === "supabase";
  const [filter, setFilter] = useState<FilterKind>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [showForm, setShowForm] = useState(false);

  const defaultProject = fixedProjectId ?? projects[0]?.id ?? "";
  const [projectId, setProjectId] = useState(defaultProject);
  const [title, setTitle] = useState("");
  const [deadlineDate, setDeadlineDate] = useState("");
  const [deadlineTime, setDeadlineTime] = useState("18:00");
  const [originalDeadline, setOriginalDeadline] = useState("");
  const [timingChoice, setTimingChoice] = useState<DefaultReminderTiming>(preferences.defaultTiming);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState("");

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects]);

  const counts = useMemo(() => {
    const base = { all: 0, overdue: 0, due_soon: 0, upcoming: 0, completed: 0 };
    for (const t of tasks) {
      if (!fixedProjectId && projectFilter !== "all" && t.projectId !== projectFilter) continue;
      base.all += 1;
      const u = classifyTaskDeadline(t);
      if (u === "overdue") base.overdue += 1;
      else if (u === "due_soon") base.due_soon += 1;
      else if (u === "upcoming") base.upcoming += 1;
      else if (u === "completed") base.completed += 1;
    }
    return base;
  }, [fixedProjectId, projectFilter, tasks]);

  const visible = useMemo(() => {
    const list = tasks.filter((t) => {
      if (!fixedProjectId && projectFilter !== "all" && t.projectId !== projectFilter) return false;
      if (filter === "all") return true;
      return classifyTaskDeadline(t) === filter;
    });
    return [...list].sort((a, b) => {
      if (Boolean(a.completedAt) !== Boolean(b.completedAt)) return a.completedAt ? 1 : -1;
      const da = a.deadlineAt ? Date.parse(a.deadlineAt) : Number.MAX_SAFE_INTEGER;
      const db = b.deadlineAt ? Date.parse(b.deadlineAt) : Number.MAX_SAFE_INTEGER;
      return da - db || Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [filter, fixedProjectId, projectFilter, tasks]);

  const resetForm = () => {
    setEditingId(null);
    setProjectId(fixedProjectId ?? projects[0]?.id ?? "");
    setTitle("");
    setDeadlineDate("");
    setDeadlineTime("18:00");
    setOriginalDeadline("");
    setTimingChoice(preferences.defaultTiming);
    setFormErr("");
  };

  const openCreate = () => {
    resetForm();
    if (suggestedDeadline) {
      setDeadlineDate(suggestedDeadline.date);
      setDeadlineTime(suggestedDeadline.time);
      setOriginalDeadline(suggestedDeadline.phrase);
    }
    setShowForm(true);
  };

  const openEdit = (t: BriefTask) => {
    const tz = t.timezone || preferences.timezone;
    const parts = utcIsoToLocalParts(t.deadlineAt, tz);
    setEditingId(t.id);
    setProjectId(t.projectId);
    setTitle(t.title);
    setDeadlineDate(parts?.date ?? "");
    setDeadlineTime(parts?.time ?? "18:00");
    setOriginalDeadline(t.originalDeadline ?? "");
    setTimingChoice(t.reminderPolicy ?? preferences.defaultTiming);
    setFormErr("");
    setShowForm(true);
  };

  const submitForm = async (e: FormEvent) => {
    e.preventDefault();
    setFormErr("");
    const activeProjectId = fixedProjectId || projectId || projects[0]?.id || "";
    if (!activeProjectId) {
      setFormErr("Save or open a brief before adding a task.");
      return;
    }

    setBusy(true);
    const payload = {
      projectId: activeProjectId,
      title,
      deadlineDate,
      deadlineTime,
      originalDeadline: originalDeadline.trim() || undefined,
      timezone: preferences.timezone,
      timingChoice,
    };
    const res = editingId
      ? await updateTask(user, authSource, editingId, payload, preferences.timezone)
      : await createTask(user, authSource, payload, preferences.timezone);
    setBusy(false);

    if (!res.ok) {
      setFormErr(res.error);
      return;
    }

    onTasksChange((prev) =>
      editingId
        ? prev.map((t) => (t.id === editingId ? res.data.task : t))
        : [res.data.task, ...prev],
    );
    if (res.data.reminder) {
      const rem = res.data.reminder;
      onRemindersChange((prev) => ({ ...prev, [rem.taskId]: rem }));
    }

    const msg = res.data.warning
      ? res.data.warning
      : editingId
        ? "Task updated"
        : "Task added";
    setShowForm(false);
    resetForm();
    notify(msg);
  };

  const handleToggle = async (t: BriefTask) => {
    const nextDone = !t.completedAt;
    const optimisticAt = nextDone ? new Date().toISOString() : null;
    onTasksChange((prev) => prev.map((x) => (x.id === t.id ? { ...x, completedAt: optimisticAt } : x)));
    const res = await toggleTaskComplete(user, authSource, t.id, nextDone);
    if (!res.ok) {
      onTasksChange((prev) => prev.map((x) => (x.id === t.id ? t : x)));
      notify(res.error);
      return;
    }
    onTasksChange((prev) => prev.map((x) => (x.id === t.id ? res.data.task : x)));
    if (res.data.reminder) {
      const rem = res.data.reminder;
      onRemindersChange((prev) => ({ ...prev, [rem.taskId]: rem }));
    }
    notify(res.data.warning ?? (nextDone ? "Task completed" : "Task reopened"));
  };

  const handleDelete = async (t: BriefTask) => {
    onTasksChange((prev) => prev.filter((x) => x.id !== t.id));
    const res = await deleteTask(user, authSource, t.id);
    if (!res.ok) {
      onTasksChange((prev) => [t, ...prev]);
      notify(res.error);
      return;
    }
    onRemindersChange((prev) => {
      const next = { ...prev };
      delete next[t.id];
      return next;
    });
    notify("Task deleted");
  };

  const chip = (id: FilterKind, label: string, count: number) => (
    <button
      key={id}
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className={`rounded-full px-3.5 py-1 text-[13px] font-semibold transition-colors duration-150 ${
        filter === id
          ? "bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)]"
          : "border border-[color:var(--br-line)] hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
      }`}
    >
      {label} <span className={filter === id ? "opacity-75" : "opacity-55"}>{count}</span>
    </button>
  );

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[13.5px] text-[color:var(--br-ink)]/65">
            {isCloud
              ? preferences.emailRemindersEnabled
                ? `Email reminders enabled (${preferences.timezone})`
                : `Email reminders off (${preferences.timezone})`
              : "Demo tasks stay in this browser."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {isCloud && onOpenSettings && (
            <button type="button" onClick={onOpenSettings} className={`${PILL} !px-4 !py-1.5 !text-[13px]`}>
              Reminder settings
            </button>
          )}
          <button
            type="button"
            onClick={() => (showForm ? (setShowForm(false), resetForm()) : openCreate())}
            disabled={!fixedProjectId && projects.length === 0}
            className={`${PILL_SOLID} !px-4 !py-1.5 !text-[13px]`}
          >
            {showForm ? "Cancel" : "Add task"}
          </button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {showForm && (
          <motion.form
            key="task-form"
            onSubmit={submitForm}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            className="mt-5 overflow-hidden rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/45 p-4 sm:p-5"
          >
            <div className="grid gap-3.5">
              {!fixedProjectId && !editingId && (
                <div>
                  <label htmlFor="tm-brief" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                    Brief
                  </label>
                  <select
                    id="tm-brief"
                    className={FIELD}
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    required
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.title}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="tm-title" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                  Task title
                </label>
                <input
                  id="tm-title"
                  className={FIELD}
                  placeholder="e.g. Confirm client logo & launch checklist"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={200}
                  required
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="tm-date" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                    Deadline date ({preferences.timezone})
                  </label>
                  <input
                    id="tm-date"
                    type="date"
                    className={FIELD}
                    value={deadlineDate}
                    onChange={(e) => setDeadlineDate(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="tm-time" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                    Deadline time
                  </label>
                  <input
                    id="tm-time"
                    type="time"
                    className={FIELD}
                    value={deadlineTime}
                    onChange={(e) => setDeadlineTime(e.target.value)}
                    disabled={!deadlineDate}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="tm-policy" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                    Reminder timing
                  </label>
                  <select
                    id="tm-policy"
                    className={FIELD}
                    value={timingChoice}
                    onChange={(e) => setTimingChoice(e.target.value as DefaultReminderTiming)}
                    disabled={!deadlineDate}
                  >
                    <option value="auto">Automatic (2h today/tomorrow, 24h earlier)</option>
                    <option value="today_or_tomorrow_2h">{POLICY_LABELS.today_or_tomorrow_2h}</option>
                    <option value="other_24h">{POLICY_LABELS.other_24h}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="tm-note" className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">
                    Client phrase (optional)
                  </label>
                  <input
                    id="tm-note"
                    className={FIELD}
                    placeholder="e.g. by Friday EOD"
                    value={originalDeadline}
                    onChange={(e) => setOriginalDeadline(e.target.value)}
                    maxLength={120}
                    disabled={!deadlineDate}
                  />
                </div>
              </div>

              {formErr && (
                <p role="alert" className="rounded-lg bg-[rgba(185,116,27,0.12)] px-3.5 py-2 text-[13.5px] font-medium text-[color:var(--br-amber)]">
                  {formErr}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button type="submit" disabled={busy} className={PILL_SOLID}>
                  {busy ? "Saving…" : editingId ? "Save task" : "Create task"}
                </button>
                {suggestedDeadline && !editingId && (
                  <button
                    type="button"
                    onClick={() => {
                      setDeadlineDate(suggestedDeadline.date);
                      setDeadlineTime(suggestedDeadline.time);
                      setOriginalDeadline(suggestedDeadline.phrase);
                    }}
                    className="text-[13px] font-semibold text-[color:var(--br-orange)] underline underline-offset-4"
                  >
                    Use brief deadline (“{suggestedDeadline.phrase}”)
                  </button>
                )}
              </div>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {tasks.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {chip("all", "All", counts.all)}
            {chip("overdue", "Overdue", counts.overdue)}
            {chip("due_soon", "Due soon", counts.due_soon)}
            {chip("upcoming", "Upcoming", counts.upcoming)}
            {chip("completed", "Completed", counts.completed)}
          </div>
          {!fixedProjectId && projects.length > 1 && (
            <select
              aria-label="Filter tasks by brief"
              className="rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)] px-3.5 py-1 text-[13px] font-semibold outline-none focus:border-[color:var(--br-orange)]"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="all">All briefs</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.title}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {loading ? (
        <p className="mt-6 text-[15px] text-[color:var(--br-ink)]/55">Loading tasks...</p>
      ) : error ? (
        <p role="alert" className="mt-6 text-[15px] text-[color:var(--br-amber)]">{error}</p>
      ) : tasks.length === 0 ? (
        <p className="mt-6 text-[15px] text-[color:var(--br-ink)]/60">
          {!fixedProjectId && projects.length === 0
            ? "Save a brief first, then add deliverable tasks and deadline reminders here."
            : "No tasks yet. Add a deliverable task with a deadline to track progress and schedule email reminders."}
        </p>
      ) : visible.length === 0 ? (
        <p className="mt-6 border-t border-[color:var(--br-line)] pt-6 text-[15px] text-[color:var(--br-ink)]/60">
          No tasks match the current filter.
        </p>
      ) : (
        <ul className="mt-4">
          <AnimatePresence initial={false}>
            {visible.map((t) => {
              const urgency = classifyTaskDeadline(t);
              const badge = URGENCY_BADGE[urgency];
              const rem = remindersByTask[t.id];
              const tz = t.timezone || preferences.timezone;
              const briefTitle = projectNames.get(t.projectId);
              return (
                <motion.li
                  key={t.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                  className="border-t border-[color:var(--br-line)] py-4"
                >
                  <div className="flex items-start gap-3.5">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={Boolean(t.completedAt)}
                      aria-label={t.completedAt ? `Reopen ${t.title}` : `Complete ${t.title}`}
                      onClick={() => void handleToggle(t)}
                      className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 transition-colors duration-200 ${
                        t.completedAt
                          ? "border-[color:var(--br-green)] bg-[color:var(--br-green)] text-white"
                          : "border-[color:var(--br-ink)]/35 text-transparent hover:border-[color:var(--br-green)]"
                      }`}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M3 8.5l3.2 3.2L13 4.8" />
                      </svg>
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className={`text-[15.5px] font-bold leading-snug ${t.completedAt ? "text-[color:var(--br-ink)]/45 line-through" : ""}`}>
                          {t.title}
                        </p>
                        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[color:var(--br-ink)]/65">
                        {t.deadlineAt ? (
                          <span>
                            Due {formatDeadlineInZone(t.deadlineAt, tz)} ({tz})
                            {t.originalDeadline && t.originalDeadline !== formatDeadlineInZone(t.deadlineAt, tz)
                              ? ` · “${t.originalDeadline}”`
                              : ""}
                          </span>
                        ) : (
                          <span>No deadline set</span>
                        )}
                        {!fixedProjectId && briefTitle && (
                          <span className="text-[color:var(--br-ink)]/50">· {briefTitle}</span>
                        )}
                      </div>

                      <p className="mt-1 text-[12.5px] text-[color:var(--br-ink)]/55">
                        {reminderSummary(t, rem, preferences, isCloud)}
                      </p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-4 text-[13px] font-semibold">
                        <button
                          type="button"
                          onClick={() => openEdit(t)}
                          className="text-[color:var(--br-ink)]/75 underline decoration-transparent decoration-2 underline-offset-4 hover:text-[color:var(--br-ink)] hover:decoration-[color:var(--br-orange)]"
                        >
                          Edit
                        </button>
                        {onOpenProject && (
                          <button
                            type="button"
                            onClick={() => onOpenProject(t.projectId)}
                            className="text-[color:var(--br-orange)] underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-[color:var(--br-orange)]"
                          >
                            Open brief
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDelete(t)}
                          className="text-[color:var(--br-amber)] underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-[color:var(--br-amber)]"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </div>
  );
}
