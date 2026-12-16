import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

// The bar is rebuilt when the page changes; these remember its last state so it never flashes or jumps.
let headerSeen = false;
let lastNav: "brief" | "user" | null = null;
import { DUR, EASE_SMOOTH } from "../lib/motion";

/** Shared top bar for the home page and the workspace. */
export default function Navbar({ onHome, children }: { onHome: () => void; children?: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <motion.header
      initial={headerSeen ? false : { opacity: 0, y: -6 }}
      onAnimationComplete={() => { headerSeen = true; }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
      className={`br-glass-nav sticky top-0 z-40 ${scrolled ? "is-scrolled" : ""}`}
    >
      <div className="mx-auto flex h-[60px] max-w-[1400px] items-center justify-between px-5 sm:px-8">
        <motion.button
          type="button"
          onClick={onHome}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
          className="br-display rounded-lg px-1.5 py-1 text-[22px] font-bold sm:text-[26px] transition-opacity duration-150 hover:opacity-80"
          aria-label="BriefReady home"
        >
          BriefReady
        </motion.button>
        <nav className="flex items-center gap-2 sm:gap-5" aria-label="Main">{children}</nav>
      </div>
    </motion.header>
  );
}

/** Phone-only menu: three lines at the top right that open a small panel with the given options. */
export function MobileMenu({ items }: { items: { label: string; onClick: () => void; primary?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const bar = "absolute left-0 block h-[2px] w-[20px] rounded-full bg-[color:var(--br-ink)] transition-all duration-300 ease-out";
  return (
    <div ref={ref} className="relative sm:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        className="grid h-10 w-10 place-items-center rounded-full transition-colors duration-200 active:bg-[rgba(var(--br-ink-rgb),0.08)]"
      >
        <span className="relative block h-[14px] w-[20px]" aria-hidden>
          <span className={`${bar} ${open ? "top-[6px] rotate-45" : "top-0"}`} />
          <span className={`${bar} top-[6px] ${open ? "opacity-0" : "opacity-100"}`} />
          <span className={`${bar} ${open ? "top-[6px] -rotate-45" : "top-[12px]"}`} />
        </span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
            style={{ transformOrigin: "top right" }}
            className="absolute right-0 top-[calc(100%+10px)] z-50 w-[220px] overflow-hidden rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-1.5 shadow-[0_18px_40px_-16px_rgba(0,0,0,0.4)]"
          >
            {items.map((it) => (
              <button
                key={it.label}
                role="menuitem"
                type="button"
                onClick={() => { setOpen(false); it.onClick(); }}
                className={`flex w-full items-center rounded-xl px-4 py-3 text-left text-[15px] font-semibold transition-colors ${
                  it.primary
                    ? "bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)] active:opacity-90"
                    : "active:bg-[rgba(var(--br-ink-rgb),0.07)]"
                }`}
              >
                {it.label}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function NavLink({ children, onClick, active = false }: { children: ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      whileTap={{ scale: 0.97 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      className={`rounded-full px-3 py-1.5 text-[14px] font-semibold underline decoration-2 underline-offset-[6px] transition-[background-color,color,text-decoration-color] duration-200 ${
        active
          ? "bg-[rgba(var(--br-ink-rgb),0.06)] text-[color:var(--br-ink)] decoration-[color:var(--br-orange)]"
          : "decoration-transparent hover:bg-[rgba(var(--br-ink-rgb),0.04)] hover:decoration-[color:var(--br-orange)]"
      }`}
    >
      {children}
    </motion.button>
  );
}

export function NavButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.97 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      className="rounded-full bg-[color:var(--br-ink)] px-4 py-2 text-[13.5px] font-semibold text-[color:var(--br-on-ink)] shadow-[0_2px_8px_rgba(var(--br-ink-rgb),0.08)] transition-shadow duration-200 hover:shadow-[0_4px_14px_rgba(var(--br-ink-rgb),0.14)]"
    >
      {children}
    </motion.button>
  );
}

const IconDoc = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" />
  </svg>
);
const IconSun = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="3.6" /><path d="M12 2.5v2.3M12 19.2v2.3M2.5 12h2.3M19.2 12h2.3M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
  </svg>
);

/** Signed-in navigation: a pill with Brief (main workspace) and User (account page), plus the avatar circle.
 *  The black pill slides from the previous page's item to the current one, so changing page feels continuous. */
export function NavPills({ user, current, onBrief, onUser, alertCount = 0, onBell }: { user: string; current: "brief" | "user"; onBrief: () => void; onUser: () => void; alertCount?: number; onBell?: () => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [shown, setShown] = useState<"brief" | "user">(lastNav ?? current);
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);

  const measure = () => { const el = refs.current[shown]; if (el) setBox({ x: el.offsetLeft, w: el.offsetWidth }); };
  useLayoutEffect(measure, [shown]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
  useEffect(() => {
    lastNav = current;
    if (shown === current) { setReady(true); return; }
    let id2 = 0;
    const id1 = requestAnimationFrame(() => { setReady(true); id2 = requestAnimationFrame(() => setShown(current)); });
    return () => { cancelAnimationFrame(id1); cancelAnimationFrame(id2); };
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = (id: "brief" | "user", label: string, icon: ReactNode, onClick: () => void) => (
    <motion.button
      key={id}
      ref={(el) => { refs.current[id] = el; }}
      type="button"
      onClick={onClick}
      whileTap={{ scale: 0.96 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      aria-current={current === id ? "page" : undefined}
      className={`relative z-10 flex items-center gap-1.5 rounded-full px-3 py-2 text-[13px] font-semibold transition-colors duration-300 sm:gap-2 sm:px-4 sm:text-[14px] ${
        shown === id ? "text-[color:var(--br-on-ink)]" : "hover:bg-[rgba(var(--br-ink-rgb),0.06)]"
      }`}
    >
      {icon}
      {label}
    </motion.button>
  );
  return (
    <>
      <div className="relative flex items-center gap-1 rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-1 shadow-[0_6px_18px_-10px_rgba(var(--br-ink-rgb),0.25)]">
        {box && (
          <span
            aria-hidden
            className="absolute bottom-1 top-1 rounded-full bg-[color:var(--br-ink)]"
            style={{
              left: box.x,
              width: box.w,
              transition: ready ? "left 420ms cubic-bezier(0.22,1,0.36,1), width 420ms cubic-bezier(0.22,1,0.36,1)" : "none",
            }}
          />
        )}
        {item("brief", "Brief", <IconDoc />, onBrief)}
        {item("user", "User", <IconSun />, onUser)}
      </div>
      {onBell && (
        <button
          type="button"
          onClick={onBell}
          aria-label={alertCount ? `Notifications, ${alertCount} need attention` : "Notifications"}
          className="relative grid h-8 w-8 place-items-center rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)] transition-colors hover:bg-[rgba(var(--br-ink-rgb),0.06)] sm:h-9 sm:w-9"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 16V11a6 6 0 1112 0v5l1.6 2H4.4L6 16zM10 20.5a2 2 0 004 0" />
          </svg>
          {alertCount > 0 && (
            <span className="absolute -right-1 -top-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[#dc3c3c] px-1 text-[10.5px] font-bold leading-none text-white">{alertCount > 9 ? "9+" : alertCount}</span>
          )}
        </button>
      )}
      <motion.button
        type="button"
        onClick={onUser}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
        aria-label={`Account: ${user}`}
        title={user}
        className="grid h-8 w-8 place-items-center rounded-full border-2 border-[color:var(--br-ink)] bg-gradient-to-br sm:h-9 sm:w-9 from-[#f69454] to-[#ee5a2b] text-[13px] font-bold uppercase text-white sm:text-[14px]"
      >
        {user.charAt(0)}
      </motion.button>
    </>
  );
}

/** Signed-in user button: initial, username, and a link to the account page. */
export function NavUser({ user, onClick, active = false }: { user: string; onClick: () => void; active?: boolean }) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      whileTap={{ scale: 0.97 }}
      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
      aria-label={`Account: ${user}`}
      className={`flex items-center gap-2 rounded-full py-1 pl-1 pr-3 text-[14px] font-semibold transition-colors duration-200 ${
        active ? "bg-[rgba(var(--br-ink-rgb),0.08)]" : "hover:bg-[rgba(var(--br-ink-rgb),0.05)]"
      }`}
    >
      <span className="grid h-7 w-7 place-items-center rounded-full bg-[color:var(--br-ink)] text-[13px] font-bold uppercase text-[color:var(--br-on-ink)]" aria-hidden>
        {user.charAt(0)}
      </span>
      <span className="max-w-[120px] truncate">{user}</span>
    </motion.button>
  );
}
