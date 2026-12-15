import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  changePassword,
  changeSupabasePassword,
  changeSupabaseUsername,
  changeUsername,
  deleteAccount,
  MIN_PASSWORD,
  USERNAME_RE,
  type AuthSource,
} from "../../lib/auth";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import {
  detectBrowserTimeZone,
  TIMING_LABELS,
  timezoneOptions,
  type DefaultReminderTiming,
} from "../../lib/reminderMath";
import {
  saveReminderPreferences,
  type ReminderPreferences,
  type TaskReminder,
} from "../../lib/reminders";
import { clearUserData, hasUserData, moveUserData } from "../../lib/storage";
import { getTheme, setTheme, type Theme } from "../../lib/theme";
import { BOX, FIELD, PILL, PILL_SOLID } from "./bits";

type Panel = "username" | "password" | "reminders" | "delete" | null;

function Row({ title, hint, action, children }: { title: string; hint: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="border-t border-[color:var(--br-line)] py-5">
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <div className="min-w-0">
          <p className="text-[15.5px] font-bold">{title}</p>
          <p className="mt-0.5 text-[13.5px] text-[color:var(--br-ink)]/60">{hint}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function Drawer({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
          className="overflow-hidden"
        >
          <div className="pt-4">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const Label = ({ id, children }: { id: string; children: ReactNode }) => (
  <label htmlFor={id} className="mb-1.5 block text-[12.5px] font-semibold text-[color:var(--br-ink)]/70">{children}</label>
);

const Err = ({ text }: { text: string }) =>
  text ? <p role="alert" className="mt-3 rounded-lg bg-[rgba(185,116,27,0.12)] px-3.5 py-2.5 text-[13.5px] font-medium text-[color:var(--br-amber)]">{text}</p> : null;

/** Settings box: theme, username, password, delete account. */
export default function AccountSettings({
  user,
  authSource,
  reminderPrefs,
  onReminderPrefsChange,
  onUserChanged,
  onAccountDeleted,
  notify,
}: {
  user: string;
  authSource: AuthSource;
  reminderPrefs?: ReminderPreferences;
  onReminderPrefsChange?: (prefs: ReminderPreferences, remindersByTask?: Record<string, TaskReminder>) => void;
  onUserChanged: (name: string) => void;
  onAccountDeleted: () => void;
  notify: (msg: string) => void;
}) {
  const isSupabase = authSource === "supabase";
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const [newName, setNewName] = useState("");
  const [pwForName, setPwForName] = useState("");
  const [curPw, setCurPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [nextPw2, setNextPw2] = useState("");
  const [pwForDelete, setPwForDelete] = useState("");
  const [sure, setSure] = useState(false);
  const [emailEnabled, setEmailEnabled] = useState(reminderPrefs?.emailRemindersEnabled ?? false);
  const [remZone, setRemZone] = useState(reminderPrefs?.timezone ?? detectBrowserTimeZone());
  const [remTiming, setRemTiming] = useState<DefaultReminderTiming>(reminderPrefs?.defaultTiming ?? "auto");

  useEffect(() => {
    if (!reminderPrefs) return;
    setEmailEnabled(reminderPrefs.emailRemindersEnabled);
    setRemZone(reminderPrefs.timezone);
    setRemTiming(reminderPrefs.defaultTiming);
  }, [reminderPrefs]);

  const toggle = (p: Exclude<Panel, null>) => {
    setErr("");
    setNewName(""); setPwForName(""); setCurPw(""); setNextPw(""); setNextPw2(""); setPwForDelete(""); setSure(false);
    if (p === "reminders" && reminderPrefs) {
      setEmailEnabled(reminderPrefs.emailRemindersEnabled);
      setRemZone(reminderPrefs.timezone);
      setRemTiming(reminderPrefs.defaultTiming);
    }
    setPanel((cur) => (cur === p ? null : p));
  };
  const pick = (t: Theme) => { setThemeState(t); setTheme(t); };

  const submitName = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    const trimmed = newName.trim();
    if (!trimmed) { setErr("Enter a new username."); return; }
    if (!USERNAME_RE.test(trimmed)) {
      setErr("Username must be 3 to 20 characters: letters, numbers, dot or underscore.");
      return;
    }
    if (trimmed === user) { setErr("That is already your username."); return; }
    if (!isSupabase && trimmed.toLowerCase() !== user.toLowerCase() && hasUserData(trimmed)) {
      setErr("Saved briefs already exist under that username on this browser. Choose a different username.");
      return;
    }

    setBusy(true);
    const r = isSupabase
      ? await changeSupabaseUsername(user, trimmed)
      : await changeUsername(user, trimmed, pwForName);
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }

    setNewName("");
    setPwForName("");
    onUserChanged(r.user);
    setPanel(null);
    if (isSupabase) {
      moveUserData(user, r.user);
      notify(`Username changed to ${r.user}`);
      return;
    }
    const moved = moveUserData(user, r.user); // every saved brief follows the new name safely
    notify(moved ? `Username changed to ${r.user}` : `Username changed to ${r.user} (existing local data kept separate)`);
  };

  const submitPw = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    if (!curPw || !nextPw || !nextPw2) { setErr("Please fill in all password fields."); return; }
    if (nextPw.length < MIN_PASSWORD) { setErr(`New password must be at least ${MIN_PASSWORD} characters.`); return; }
    if (nextPw === curPw) { setErr("Choose a password different from the current one."); return; }
    if (nextPw !== nextPw2) { setErr("The two new passwords do not match."); return; }

    setBusy(true);
    const r = isSupabase
      ? await changeSupabasePassword(curPw, nextPw)
      : await changePassword(user, curPw, nextPw);
    setBusy(false);
    setCurPw("");
    setNextPw("");
    setNextPw2("");
    if (!r.ok) { setErr(r.error); return; }
    setPanel(null);
    notify("Password changed");
  };

  const submitReminders = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    const res = await saveReminderPreferences(user, authSource, {
      emailRemindersEnabled: emailEnabled,
      timezone: remZone,
      defaultTiming: remTiming,
    });
    setBusy(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    onReminderPrefsChange?.(res.data.preferences, res.data.remindersByTask);
    setPanel(null);
    notify(res.data.warning ?? "Deadline reminder settings saved");
  };

  const submitDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (isSupabase) {
      setErr("Secure account deletion requires a backend endpoint and is not available yet.");
      return;
    }
    if (!sure) { setErr("Tick the box to confirm."); return; }
    setBusy(true); setErr("");
    const r = await deleteAccount(user, pwForDelete);
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    clearUserData(user);
    onAccountDeleted();
  };

  const themeCard = (t: Theme, label: string, hint: string) => {
    const on = theme === t;
    const dark = t === "dark";
    return (
      <button
        key={t}
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => pick(t)}
        className={`rounded-[26px] border-2 bg-[color:var(--br-surface)] p-3 text-left transition-[border-color,box-shadow] duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)] ${
          on ? "border-[color:var(--br-orange)] shadow-[0_0_0_5px_rgba(242,100,48,0.14),0_12px_30px_-14px_rgba(242,100,48,0.45)]" : "border-[color:var(--br-line)] hover:border-[rgba(var(--br-ink-rgb),0.25)]"
        }`}
      >
        <div className="rounded-2xl border border-[color:var(--br-line)] p-4" style={{ background: dark ? "#121211" : "#f3f1ea" }} aria-hidden>
          <div className="h-2.5 w-9 rounded-full" style={{ background: dark ? "#f3f1ea" : "#141413" }} />
          <div className="mt-3 h-8 rounded-lg border" style={{ background: dark ? "#1d1c1a" : "#ffffff", borderColor: dark ? "#2c2a27" : "#e4e1d8" }} />
          <div className="mt-2.5 h-2 w-12 rounded-full bg-[#f26430]" />
        </div>
        <div className="flex items-start justify-between gap-3 px-2 pb-1 pt-3.5">
          <div>
            <p className="text-[16px] font-bold">{label}</p>
            <p className="mt-0.5 text-[13.5px] text-[color:var(--br-ink)]/60">{hint}</p>
          </div>
          <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${on ? "border-[#f26430] bg-[#f26430]" : "border-[color:var(--br-line)]"}`} aria-hidden>
            {on && <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2l2.4 2.4 4.6-5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
          </span>
        </div>
      </button>
    );
  };

  return (
    <section className={BOX} aria-labelledby="settings-h">
      <h2 id="settings-h" className="br-display text-[clamp(24px,3vw,32px)] font-bold">Settings</h2>

      <div className="mt-5">
        <Row title="Theme" hint="Pick how BriefReady looks. The layout stays the same; only the colours change.">
          {/* Phones: a simple switch. Larger screens: the two preview cards. */}
          <div className="mt-4 flex items-center justify-between gap-4 rounded-2xl border border-[color:var(--br-line)] px-4 py-3 sm:hidden">
            <span className="text-[15px] font-semibold">Dark mode</span>
            <button
              type="button"
              role="switch"
              aria-checked={theme === "dark"}
              aria-label="Dark mode"
              onClick={() => pick(theme === "dark" ? "light" : "dark")}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-300 ${theme === "dark" ? "bg-[#f26430]" : "bg-[rgba(var(--br-ink-rgb),0.2)]"}`}
            >
              <span className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-300 ease-out ${theme === "dark" ? "translate-x-5" : "translate-x-0"}`} />
            </button>
          </div>
          <div role="radiogroup" aria-label="Theme" className="mt-4 hidden gap-4 sm:grid sm:grid-cols-2">
            {themeCard("light", "Light", "Warm cream, the default")}
            {themeCard("dark", "Black", "Easy on the eyes at night")}
          </div>
        </Row>

        <Row
          title="Username"
          hint={`Currently ${user}. Your saved briefs move with it.`}
          action={<button type="button" onClick={() => toggle("username")} aria-expanded={panel === "username"} className={PILL}>{panel === "username" ? "Cancel" : "Change username"}</button>}
        >
          <Drawer open={panel === "username"}>
            <form onSubmit={submitName} className="grid max-w-[460px] gap-3.5" noValidate>
              <div><Label id="nu">New username</Label><input id="nu" className={FIELD} value={newName} onChange={(e) => setNewName(e.target.value)} autoComplete="username" maxLength={20} required /></div>
              {!isSupabase && (
                <div><Label id="nup">Current password</Label><input id="nup" type="password" className={FIELD} value={pwForName} onChange={(e) => setPwForName(e.target.value)} autoComplete="current-password" required /></div>
              )}
              <Err text={err} />
              <div><button type="submit" disabled={busy} className={PILL_SOLID}>{busy ? "Saving…" : "Save username"}</button></div>
            </form>
          </Drawer>
        </Row>

        <Row
          title="Password"
          hint={`At least ${MIN_PASSWORD} characters.`}
          action={<button type="button" onClick={() => toggle("password")} aria-expanded={panel === "password"} className={PILL}>{panel === "password" ? "Cancel" : "Change password"}</button>}
        >
          <Drawer open={panel === "password"}>
            <form onSubmit={submitPw} className="grid max-w-[460px] gap-3.5" noValidate>
              <div><Label id="cp">Current password</Label><input id="cp" type="password" className={FIELD} value={curPw} onChange={(e) => setCurPw(e.target.value)} autoComplete="current-password" required /></div>
              <div><Label id="np">New password</Label><input id="np" type="password" className={FIELD} value={nextPw} onChange={(e) => setNextPw(e.target.value)} autoComplete="new-password" required /></div>
              <div><Label id="np2">Repeat new password</Label><input id="np2" type="password" className={FIELD} value={nextPw2} onChange={(e) => setNextPw2(e.target.value)} autoComplete="new-password" required /></div>
              <Err text={err} />
              <div><button type="submit" disabled={busy} className={PILL_SOLID}>{busy ? "Saving…" : "Save password"}</button></div>
            </form>
          </Drawer>
        </Row>

        <Row
          title="Deadline reminders"
          hint={
            isSupabase
              ? `${reminderPrefs?.emailRemindersEnabled ? "Email reminders on" : "Email reminders off"} · ${reminderPrefs?.timezone ?? remZone}`
              : "Email reminders are disabled for demo accounts; local preferences only."
          }
          action={
            <button type="button" onClick={() => toggle("reminders")} aria-expanded={panel === "reminders"} className={PILL}>
              {panel === "reminders" ? "Cancel" : "Configure"}
            </button>
          }
        >
          <Drawer open={panel === "reminders"}>
            <form onSubmit={submitReminders} className="grid max-w-[460px] gap-3.5" noValidate>
              <div className="flex items-center justify-between gap-4 rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/45 px-4 py-3">
                <div className="min-w-0">
                  <label htmlFor="rem-email-switch" className="block cursor-pointer text-[14.5px] font-bold">Email deadline reminders</label>
                  <span className="mt-0.5 block text-[12.5px] text-[color:var(--br-ink)]/60">
                    {isSupabase
                      ? "Send automated reminders to your verified account email."
                      : "Stored locally in demo mode without sending emails."}
                  </span>
                </div>
                <button
                  id="rem-email-switch"
                  type="button"
                  role="switch"
                  aria-checked={emailEnabled}
                  aria-label="Email deadline reminders"
                  onClick={() => setEmailEnabled((v) => !v)}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-300 ${
                    emailEnabled ? "bg-[#f26430]" : "bg-[rgba(var(--br-ink-rgb),0.2)]"
                  }`}
                >
                  <span className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-300 ease-out ${emailEnabled ? "translate-x-5" : "translate-x-0"}`} />
                </button>
              </div>

              <div>
                <Label id="rem-tz">Timezone</Label>
                <select id="rem-tz" className={FIELD} value={remZone} onChange={(e) => setRemZone(e.target.value)}>
                  {timezoneOptions(remZone).map((tz) => (
                    <option key={tz} value={tz}>{tz}</option>
                  ))}
                </select>
              </div>

              <div>
                <Label id="rem-timing">Default reminder timing</Label>
                <select id="rem-timing" className={FIELD} value={remTiming} onChange={(e) => setRemTiming(e.target.value as DefaultReminderTiming)}>
                  {(Object.keys(TIMING_LABELS) as DefaultReminderTiming[]).map((k) => (
                    <option key={k} value={k}>{TIMING_LABELS[k]}</option>
                  ))}
                </select>
              </div>

              <Err text={err} />
              <div>
                <button type="submit" disabled={busy} className={PILL_SOLID}>
                  {busy ? "Saving…" : "Save reminder settings"}
                </button>
              </div>
            </form>
          </Drawer>
        </Row>

        <Row
          title="Delete account"
          hint={
            isSupabase
              ? "Secure account deletion will be enabled in a later backend integration step."
              : "Permanently removes your account and every brief saved under it, including Recently deleted."
          }
          action={
            isSupabase ? (
              <span className="rounded-full border border-[color:var(--br-line)] px-4 py-1.5 text-[13px] font-semibold text-[color:var(--br-ink)]/55">
                Unavailable yet
              </span>
            ) : (
              <button
                type="button"
                onClick={() => toggle("delete")}
                aria-expanded={panel === "delete"}
                className="rounded-full border-2 border-[color:var(--br-amber)] px-5 py-2 text-[14px] font-semibold text-[color:var(--br-amber)] transition-colors hover:bg-[rgba(185,116,27,0.1)]"
              >
                {panel === "delete" ? "Cancel" : "Delete account"}
              </button>
            )
          }
        >
          {!isSupabase ? (
            <Drawer open={panel === "delete"}>
              <form onSubmit={submitDelete} className="grid max-w-[460px] gap-3.5">
                <p className="text-[14px] leading-relaxed text-[color:var(--br-ink)]/75">This cannot be undone. Enter your password to confirm.</p>
                <div><Label id="dp">Password</Label><input id="dp" type="password" className={FIELD} value={pwForDelete} onChange={(e) => setPwForDelete(e.target.value)} autoComplete="current-password" required /></div>
                <label className="flex items-start gap-2.5 text-[14px]">
                  <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 h-4 w-4 accent-[color:var(--br-amber)]" />
                  <span>I understand my account and all my briefs will be deleted permanently.</span>
                </label>
                <Err text={err} />
                <div>
                  <button type="submit" disabled={busy} className="rounded-full border-2 border-[color:var(--br-amber)] bg-[color:var(--br-amber)] px-5 py-2 text-[14px] font-semibold text-[color:var(--br-surface)] transition-transform hover:scale-[1.03] disabled:opacity-45">
                    {busy ? "Deleting…" : "Delete my account"}
                  </button>
                </div>
              </form>
            </Drawer>
          ) : (
            <p className="mt-2.5 max-w-[60ch] text-[13px] leading-relaxed text-[color:var(--br-ink)]/55">
              Deleting a Supabase Auth account requires a verified backend endpoint and cannot be run safely from the browser. Your account and saved briefs are unchanged.
            </p>
          )}
        </Row>
      </div>
    </section>
  );
}
