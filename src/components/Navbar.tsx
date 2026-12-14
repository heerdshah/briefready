import { motion } from "framer-motion";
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
          className="br-display rounded-lg px-1.5 py-1 text-[26px] font-bold transition-opacity duration-150 hover:opacity-80"
          aria-label="BriefReady home"
        >
          BriefReady
        </motion.button>
        <nav className="flex items-center gap-3 sm:gap-5" aria-label="Main">{children}</nav>
      </div>
    </motion.header>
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
export function NavPills({ user, current, onBrief, onUser }: { user: string; current: "brief" | "user"; onBrief: () => void; onUser: () => void }) {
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
      className={`relative z-10 flex items-center gap-2 rounded-full px-4 py-2 text-[14px] font-semibold transition-colors duration-300 ${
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
      <motion.button
        type="button"
        onClick={onUser}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
        aria-label={`Account: ${user}`}
        title={user}
        className="grid h-9 w-9 place-items-center rounded-full border-2 border-[color:var(--br-ink)] bg-gradient-to-br from-[#f69454] to-[#ee5a2b] text-[14px] font-bold uppercase text-white"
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
