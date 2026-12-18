import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  changePassword,
  changeSupabasePassword,
  changeSupabaseUsername,
  changeUsername,
  deleteAccount,
  deleteSupabaseAccount,
  MIN_PASSWORD,
  USERNAME_RE,
  type AuthSource,
} from "../../lib/auth";
import {
  getEmailReminderPreferenceCloud,
  resetBriefReminderSyncState,
  setEmailReminderPreferenceCloud,
  syncAllBriefRemindersCloud,
  type EmailReminderPreference,
} from "../../lib/briefReminders";
import { fetchHistoryAndTrashCloud } from "../../lib/cloudStorage";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { clearUserData, hasUserData, moveUserData, type HistoryItem } from "../../lib/storage";
import { getTheme, setTheme, type Theme } from "../../lib/theme";
import { BOX, FIELD, PILL, PILL_SOLID } from "./bits";

type Panel = "username" | "password" | "delete" | null;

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
  briefs,
  briefsLoading = false,
  onUserChanged,
  onAccountDeleted,
  notify,
}: {
  user: string;
  authSource: AuthSource;
  briefs?: HistoryItem[];
  briefsLoading?: boolean;
  onUserChanged: (name: string) => void;
  onAccountDeleted: () => void;
  notify: (msg: string) => void;
}) {
  const isSupabase = authSource === "supabase";
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [reminderPref, setReminderPref] = useState<EmailReminderPreference>({
    emailRemindersEnabled: false,
    timezone: "UTC",
    defaultTiming: "auto",
  });
  const [prefLoading, setPrefLoading] = useState<boolean>(() => isSupabase);
  const [prefSaving, setPrefSaving] = useState(false);
  const [prefErr, setPrefErr] = useState("");

  useEffect(() => {
    if (!isSupabase) {
      setPrefLoading(false);
      setPrefErr("");
      setReminderPref({ emailRemindersEnabled: false, timezone: "UTC", defaultTiming: "auto" });
      return;
    }
    let cancelled = false;
    setPrefLoading(true);
    setPrefErr("");
    (async () => {
      try {
        const res = await getEmailReminderPreferenceCloud();
        if (cancelled) return;
        if (!res.ok) {
          setPrefErr(res.error);
          return;
        }
        setReminderPref(res.data);
      } catch {
        if (cancelled) return;
        setPrefErr("Could not load email deadline reminder preference.");
      } finally {
        if (!cancelled) setPrefLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isSupabase, user]);

  const toggleEmailReminders = async () => {
    if (!isSupabase || prefLoading || prefSaving) return;
    const nextEnabled = !reminderPref.emailRemindersEnabled;
    setPrefErr("");
    setPrefSaving(true);
    try {
      const res = await setEmailReminderPreferenceCloud(nextEnabled, reminderPref.timezone);
      if (!res.ok) {
        setPrefErr(res.error);
        return;
      }
      setReminderPref(res.data);

      let activeBriefs = briefs;
      if (activeBriefs === undefined || briefsLoading) {
        const histRes = await fetchHistoryAndTrashCloud(user);
        if (!histRes.ok) {
          setPrefErr(
            nextEnabled
              ? "Preference saved, but existing briefs could not be loaded to schedule reminders right now."
              : "Preference saved, but existing reminders could not be synced right now.",
          );
          return;
        }
        activeBriefs = histRes.data.history;
      }

      resetBriefReminderSyncState();
      const syncRes = await syncAllBriefRemindersCloud(activeBriefs, { force: true });
      if (!syncRes.ok) {
        if (syncRes.code === "api_not_configured" && nextEnabled) {
          setPrefErr("Preference saved, but reminder server URL (VITE_API_URL) is not configured.");
        } else if (syncRes.code !== "api_not_configured") {
          setPrefErr("Preference saved, but reminder scheduling could not sync right now. Try saving or reopening a brief later.");
        }
        return;
      }

      notify(`Email deadline reminders turned ${res.data.emailRemindersEnabled ? "on" : "off"}`);
    } catch {
      setPrefErr("Could not update email deadline reminder preference. Please try again.");
    } finally {
      setPrefSaving(false);
    }
  };

  const [newName, setNewName] = useState("");
  const [pwForName, setPwForName] = useState("");
  const [curPw, setCurPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [nextPw2, setNextPw2] = useState("");
  const [pwForDelete, setPwForDelete] = useState("");
  const [sure, setSure] = useState(false);

  const toggle = (p: Exclude<Panel, null>) => {
    setErr("");
    setNewName(""); setPwForName(""); setCurPw(""); setNextPw(""); setNextPw2(""); setPwForDelete(""); setSure(false);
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

  const submitDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr("");
    if (!pwForDelete) { setErr("Enter your current password."); return; }
    if (!sure) { setErr("Tick the box to confirm."); return; }

    setBusy(true);
    if (isSupabase) {
      const r = await deleteSupabaseAccount(user, pwForDelete);
      setBusy(false);
      setPwForDelete("");
      if (!r.ok) { setErr(r.error); return; }
      onAccountDeleted();
      return;
    }

    const r = await deleteAccount(user, pwForDelete);
    setBusy(false);
    setPwForDelete("");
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
          title="Email deadline reminders"
          hint={
            !isSupabase
              ? "Sign in with a cloud account to receive email reminders for detected brief deadlines."
              : reminderPref.emailRemindersEnabled
                ? "On — automatic email reminders are sent before detected deadlines in active briefs."
                : "Off by default — turn on to receive automatic email reminders before detected brief deadlines."
          }
          action={
            <button
              type="button"
              role="switch"
              aria-checked={isSupabase ? reminderPref.emailRemindersEnabled : false}
              aria-label="Email deadline reminders"
              aria-busy={prefLoading || prefSaving || undefined}
              disabled={!isSupabase || prefLoading || prefSaving}
              onClick={() => void toggleEmailReminders()}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)] disabled:cursor-not-allowed disabled:opacity-45 ${
                isSupabase && reminderPref.emailRemindersEnabled
                  ? "bg-[#f26430]"
                  : "bg-[rgba(var(--br-ink-rgb),0.2)]"
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-300 ease-out ${
                  isSupabase && reminderPref.emailRemindersEnabled ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          }
        >
          {isSupabase && (prefLoading || prefSaving) && (
            <p role="status" className="mt-2 text-[12.5px] font-medium text-[color:var(--br-ink)]/55">
              {prefSaving ? "Saving reminder preference…" : "Loading reminder preference…"}
            </p>
          )}
          <Err text={prefErr} />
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
          title="Delete account"
          hint={
            isSupabase
              ? "Permanently removes your account, profile, and saved briefs across all devices."
              : "Permanently removes your account and every brief saved under it, including Recently deleted."
          }
          action={
            <button
              type="button"
              onClick={() => toggle("delete")}
              aria-expanded={panel === "delete"}
              className="rounded-full border-2 border-[color:var(--br-amber)] px-5 py-2 text-[14px] font-semibold text-[color:var(--br-amber)] transition-colors hover:bg-[rgba(185,116,27,0.1)]"
            >
              {panel === "delete" ? "Cancel" : "Delete account"}
            </button>
          }
        >
          <Drawer open={panel === "delete"}>
            <form onSubmit={submitDelete} className="grid max-w-[460px] gap-3.5" noValidate>
              <p className="text-[14px] leading-relaxed text-[color:var(--br-ink)]/75">
                {isSupabase
                  ? "This permanently deletes your account, profile, all saved briefs, and Recently deleted items. This action cannot be undone. Re-enter your current password to confirm."
                  : "This cannot be undone. Enter your password to confirm."}
              </p>
              <div><Label id="dp">Current password</Label><input id="dp" type="password" className={FIELD} value={pwForDelete} onChange={(e) => setPwForDelete(e.target.value)} autoComplete="current-password" required /></div>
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
        </Row>
      </div>
    </section>
  );
}
