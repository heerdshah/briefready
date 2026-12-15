/**
 * BriefReady: opening animation + hero landing.
 *
 * Timeline (ms)
 *    0     "What do they actually mean?" appears word by word (slow, soft)
 *  3000    open client phrases drift in
 *  3400    the question fades out
 *  4600    TORNADO: phrases orbit the centre on a flattened circle and vanish (2000 ms)
 *  5900    "BriefReady" appears at the centre
 *  6900    wordmark glides up; tagline, text-message bubble and paste line arrive
 *
 * Setup
 *  1. Put the display font at /public/fonts/BootzyTM.woff2 (see globals.css).
 *  2. Import "./globals.css" in app/layout.tsx.
 *  3. <HeroAnimation onEnter={(brief) => ...} />
 *
 * Needs: framer-motion, tailwindcss. Colors come from CSS variables in globals.css.
 */

import BubbleField from "./BubbleField";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const T = {
  fragments: 3000,
  questionOut: 3400,
  tornado: 4600,
  lockup: 6900,
} as const;
const TORNADO_SECONDS = 2;

type Stage = "hook" | "fragments" | "tornado" | "lockup";
type Tone = "o" | "v"; // o = sunset orange, v = lavender violet
type Seg = { t: string; c?: Tone };

const TONE: Record<Tone, string> = { o: "var(--br-orange)", v: "var(--br-violet)" };

interface Phrase {
  segs: Seg[];
  size: number; // px on desktop (14 to 26)
  opacity: number; // 0.45 to 0.95
  d: [number, number]; // desktop slot: fraction of half-viewport [x, y]
  m: [number, number]; // mobile slot
}

/* Slots are tuned so phrases never collide, then clamped to the viewport
   using each phrase's estimated width. */
const PHRASES: Phrase[] = [
  { segs: [{ t: "Build a " }, { t: "modern", c: "v" }, { t: " website " }, { t: "quickly", c: "o" }], size: 26, opacity: 0.95, d: [-0.5, -0.62], m: [-0.5, -0.67] },
  { segs: [{ t: "Jaldi", c: "o" }, { t: " chahiye" }], size: 24, opacity: 0.9, d: [0.58, -0.72], m: [0.55, -0.86] },
  { segs: [{ t: "How many pages?" }], size: 18, opacity: 0.7, d: [-0.76, -0.12], m: [-0.55, -0.48] },
  { segs: [{ t: "Who provides", c: "v" }, { t: " the copy?" }], size: 20, opacity: 0.8, d: [0.72, -0.22], m: [0.5, -0.29] },
  { segs: [{ t: "Budget " }, { t: "kam", c: "o" }, { t: " hai" }], size: 24, opacity: 0.85, d: [-0.58, 0.52], m: [-0.5, 0.09] },
  { segs: [{ t: "What does " }, { t: "\u2018modern\u2019", c: "v" }, { t: " mean?" }], size: 18, opacity: 0.7, d: [0.52, 0.58], m: [0.55, 0.28] },
  { segs: [{ t: "Deadline?", c: "o" }], size: 26, opacity: 0.95, d: [0.02, -0.84], m: [0.5, -0.1] },
  { segs: [{ t: "Hosting & domain?" }], size: 16, opacity: 0.5, d: [-0.12, 0.84], m: [0.5, 0.66] },
  { segs: [{ t: "Definition of done?" }], size: 18, opacity: 0.6, d: [0.8, 0.22], m: [-0.5, 0.47] },
  { segs: [{ t: "Revision limits?" }], size: 16, opacity: 0.45, d: [-0.8, 0.2], m: [-0.55, 0.85] },
];

const GLYPHS = ["<", ">", "/", "*", "|", "?", "\u2014"];
const GLYPH_COLORS = ["var(--br-ink)", "var(--br-orange)", "var(--br-ink)", "var(--br-violet)"];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const textOf = (p: Phrase) => p.segs.map((s) => s.t).join("");

/* ------------------------------------------------------------------ */
/* Phase 1: the question + orbiting micro-glyphs                       */
/* ------------------------------------------------------------------ */

const QUESTION: { text: string; light?: boolean; mark?: boolean }[] = [
  { text: "What" },
  { text: "do" },
  { text: "they" },
  { text: "actually", light: true },
  { text: "mean", mark: true },
];

function Question({ compact }: { compact: boolean }) {
  return (
    <motion.div
      className={`br-display pointer-events-none absolute inset-0 flex flex-wrap content-center items-center justify-center gap-x-[0.28em] gap-y-[0.08em] px-[6%] text-center text-[clamp(34px,8.5vw,52px)] ${compact ? "sm:text-[clamp(40px,4.6vw,64px)]" : "sm:text-[clamp(48px,6vw,84px)]"}`}
      style={{ lineHeight: 1.08 }}
      exit={{ opacity: 0, y: -12, filter: "blur(6px)", transition: { duration: 0.8, ease: EASE } }}
    >
      {QUESTION.map((w, i) => (
        <motion.span
          key={w.text}
          className="inline-block"
          style={{ fontWeight: w.light ? 300 : 700 }}
          initial={{ opacity: 0, y: 20, filter: "blur(8px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ duration: 1.1, delay: 0.25 + i * 0.42, ease: EASE }}
        >
          {w.text}
          {w.mark && <span style={{ color: "var(--br-orange)" }}>?</span>}
        </motion.span>
      ))}
    </motion.div>
  );
}

function OrbitGlyphs({ w, h, mobile }: { w: number; h: number; mobile: boolean }) {
  const items = useMemo(() => {
    const N = 16;
    return Array.from({ length: N }, (_, i) => {
      const a0 = (i / N) * Math.PI * 2 + (i % 3) * 0.05;
      const ring = i % 2 ? 1 : 0.9;
      const rx = w * 0.47 * ring;
      const ry = h * (mobile ? 0.3 : 0.36) * ring;
      const at = (da: number, k: number) => ({
        x: Math.cos(a0 + da) * rx * k,
        y: Math.sin(a0 + da) * ry * k,
      });
      const p = [at(0, 1), at(0.45, 1.06), at(0.9, 1.16)];
      return {
        glyph: GLYPHS[i % GLYPHS.length],
        color: GLYPH_COLORS[i % GLYPH_COLORS.length],
        size: 16 + ((i * 5) % 11),
        x: p.map((q) => q.x),
        y: p.map((q) => q.y),
        spin: i % 2 ? 110 : -110,
        delay: 0.15 + i * 0.05,
      };
    });
  }, [w, h, mobile]);

  return (
    <>
      {items.map((g, i) => (
        <motion.div
          key={i}
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 h-0 w-0"
          initial={{ opacity: 0, x: g.x[0], y: g.y[0] }}
          animate={{ opacity: [0, 0.85, 0], x: g.x, y: g.y, rotate: [0, g.spin / 2, g.spin] }}
          transition={{ duration: 3.8, delay: g.delay, ease: "easeInOut", times: [0, 0.35, 1] }}
        >
          <span
            className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 leading-none"
            style={{ color: g.color, fontSize: g.size, fontWeight: 300 }}
          >
            {g.glyph}
          </span>
        </motion.div>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Phases 2 and 3: open phrases, then the tornado                      */
/* ------------------------------------------------------------------ */

const SQUASH = 0.55; // flattens the orbit into an ellipse so it reads as a funnel
const STAGGER = 0.03; // each phrase leaves the ring a little after the previous one
const ease = (l: number) => 0.5 - 0.5 * Math.cos(Math.PI * l);

function FloatingPhrase({
  p,
  i,
  slot,
  stage,
  progress,
}: {
  p: Phrase;
  i: number;
  slot: { fs: number; x: number; y: number };
  stage: Stage;
  progress: MotionValue<number>;
}) {
  // Polar start point on the flattened circle, so progress 0 sits exactly on the slot
  const g = useMemo(() => {
    const yy = slot.y / SQUASH;
    return {
      r0: Math.hypot(slot.x, yy),
      t0: Math.atan2(yy, slot.x),
      spin: Math.PI * 2 * (2.1 + (i % 4) * 0.2),
      dir: i % 2 ? 1 : -1,
    };
  }, [slot.x, slot.y, i]);

  const maxD = STAGGER * (PHRASES.length - 1);
  const local = (v: number) => clamp((v - i * STAGGER) / (1 - maxD), 0, 1);
  const point = (v: number) => {
    const e = ease(local(v));
    const r = g.r0 * (1 - e);
    const th = g.t0 + g.spin * e;
    return { x: r * Math.cos(th), y: r * Math.sin(th) * SQUASH };
  };

  // Offsets from the slot, driven by the shared tornado progress (0 to 1)
  const x = useTransform(progress, (v) => point(v).x - slot.x);
  const y = useTransform(progress, (v) => point(v).y - slot.y);
  const scale = useTransform(progress, (v) => 1 - 0.85 * ease(local(v)));
  const rotate = useTransform(progress, (v) => g.dir * ease(local(v)) * 160);
  const fade = useTransform(progress, (v) => 1 - clamp((local(v) - 0.6) / 0.4, 0, 1));

  const side = slot.x >= 0 ? 1 : -1;
  const hidden = { opacity: 0, x: slot.x + side * 28, y: slot.y + 18 };
  const shown = { opacity: p.opacity, x: slot.x, y: slot.y };

  return (
    <motion.div
      className="pointer-events-none absolute left-1/2 top-1/2 h-0 w-0"
      initial={hidden}
      animate={stage === "hook" ? hidden : shown}
      transition={{ duration: 1.1, delay: 0.05 * i, ease: EASE }}
    >
      <motion.div className="absolute left-0 top-0 h-0 w-0" style={{ x, y, scale, rotate, opacity: fade }}>
        <span
          className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap"
          style={{ fontSize: slot.fs, fontWeight: 500 }}
        >
          <span
            className={stage === "fragments" ? "br-float" : "inline-block"}
            style={{ ["--d" as string]: `${i * 0.37}s` }}
          >
            {p.segs.map((s, k) => (
              <span key={k} style={s.c ? { color: TONE[s.c], fontWeight: 600 } : undefined}>
                {s.t}
              </span>
            ))}
          </span>
        </span>
      </motion.div>
    </motion.div>
  );
}

function Phrases({
  stage,
  progress,
  w,
  h,
  mobile,
}: {
  stage: Stage;
  progress: MotionValue<number>;
  w: number;
  h: number;
  mobile: boolean;
}) {
  const slots = useMemo(
    () =>
      PHRASES.map((p) => {
        const fs = mobile ? Math.max(14, Math.round(p.size * 0.72)) : p.size;
        const [fx, fy] = mobile ? p.m : p.d;
        const hw = (textOf(p).length * fs * 0.54) / 2 + 14;
        const maxX = Math.max(0, w / 2 - hw - 8);
        const maxY = Math.max(0, h / 2 - fs - 28);
        return { fs, x: clamp(fx * (w / 2), -maxX, maxX), y: clamp(fy * (h / 2), -maxY, maxY) };
      }),
    [w, h, mobile],
  );

  return (
    <>
      {PHRASES.map((p, i) => (
        <FloatingPhrase key={i} p={p} i={i} slot={slots[i]} stage={stage} progress={progress} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Phase 4: lockup, text-message bubble, paste line                    */
/* ------------------------------------------------------------------ */

const wordmarkClass = (compact: boolean) =>
  `br-display font-bold text-center ${compact ? "text-[clamp(46px,7vw,78px)]" : "text-[clamp(52px,12vw,96px)]"}`;

function TypingDots() {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <motion.div
        className="flex gap-[5px] rounded-[20px_20px_20px_6px] border border-[color:var(--br-line)] bg-[color:var(--br-surface)] px-5 py-[15px]"
        style={{ transformOrigin: "0% 100%" }}
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.12 } }}
        transition={{ duration: 0.3, ease: EASE }}
        aria-hidden
      >
        {[0, 1, 2].map((k) => (
          <motion.span
            key={k}
            className="block h-[7px] w-[7px] rounded-full"
            style={{ background: "var(--br-violet)" }}
            animate={{ y: [0, -4, 0], opacity: [0.5, 1, 0.5] }}
            transition={{ duration: 1, repeat: Infinity, delay: k * 0.15, ease: "easeInOut" }}
          />
        ))}
      </motion.div>
    </div>
  );
}

function Lockup({ skipped, compact, onEnter }: { skipped: boolean; compact: boolean; onEnter: (brief: string) => void }) {
  const [phase, setPhase] = useState<"idle" | "typing" | "bubble">("idle");
  const [value, setValue] = useState("");

  useEffect(() => {
    const ids: ReturnType<typeof setTimeout>[] = [];
    if (skipped) {
      ids.push(setTimeout(() => setPhase("bubble"), 200));
    } else {
      ids.push(setTimeout(() => setPhase("typing"), 600));
      ids.push(setTimeout(() => setPhase("bubble"), 1300));
    }
    return () => ids.forEach(clearTimeout);
  }, [skipped]);

  const k = skipped ? 0.35 : 1;
  const rise = (delay: number) => ({
    initial: { opacity: 0, y: 14 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.7, delay: delay * k, ease: EASE },
  });

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-5">
      {/* Wordmark: shares layoutId with the centred one, so it glides up into place */}
      <motion.div
        layoutId="br-wordmark"
        className={wordmarkClass(compact)}
        initial={skipped ? { opacity: 0, y: 10 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: EASE, layout: { duration: 1, ease: EASE } }}
      >
        BriefReady
      </motion.div>

      <motion.p className="mt-5 max-w-[34rem] text-center text-[15px] leading-relaxed sm:text-[17px]" {...rise(0.3)}>
        <span className="font-semibold">
          Zero-assumption project scoping<span style={{ color: "var(--br-orange)" }}>.</span>
        </span>{" "}
        <span className="font-light opacity-70">
          Clarify before you build<span style={{ color: "var(--br-orange)" }}>.</span>
        </span>
      </motion.p>

      {/* The text message: typing dots, then the bubble pops */}
      <div className="relative mt-[34px] flex min-h-[56px] items-center justify-center">
        <AnimatePresence>{phase === "typing" && <TypingDots key="typing" />}</AnimatePresence>
        {phase === "bubble" && (
          <motion.div
            className="max-w-[320px] rounded-[22px_22px_22px_6px] border border-[color:var(--br-line)] bg-[color:var(--br-surface)] px-[22px] py-[14px] text-[18px] font-medium leading-[1.35] shadow-[0_1px_2px_rgba(var(--br-ink-rgb),0.04),0_14px_30px_-14px_rgba(var(--br-ink-rgb),0.18)]"
            style={{ transformOrigin: "0% 100%" }}
            initial={{ opacity: 0, scale: 0.35, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 20 }}
          >
            Make me a website <b style={{ color: "var(--br-orange)" }}>fast</b>
          </motion.div>
        )}
      </div>

      {/* Paste line + arrow (open, no card). Hidden in the split layout, where the sign-in box sits beside it. */}
      {!compact && <motion.form
        className="mt-[22px] flex w-full max-w-[440px] items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onEnter(value);
        }}
        {...rise(1.75)}
      >
        <input
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Paste the client message as it arrived"
          aria-label="Paste the client message as it arrived"
          autoComplete="off"
          className="min-w-0 flex-1 border-0 border-b border-[color:var(--br-line)] bg-transparent py-2.5 text-[14.5px] text-[color:var(--br-ink)] outline-none transition-colors duration-300 placeholder:text-[color:var(--br-ink)] placeholder:opacity-50 focus:border-[color:var(--br-orange)]"
        />
        <button
          type="submit"
          aria-label="Scope this brief"
          className="group grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)] transition-transform duration-300 hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)]"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden className="transition-transform duration-300 group-hover:translate-x-0.5">
            <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </motion.form>}

      {!compact && <motion.button
        type="button"
        onClick={() => onEnter(value)}
        className="group mt-[22px] inline-flex items-center gap-2 text-[14px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-[6px] transition-[text-decoration-color] duration-300 hover:decoration-[color:var(--br-orange)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[color:var(--br-orange)]"
        {...rise(1.95)}
      >
        Explore workspace
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden className="transition-transform duration-300 group-hover:translate-x-1">
          <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </motion.button>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Orchestrator                                                        */
/* ------------------------------------------------------------------ */

function useBox(ref: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState({ w: 1280, h: 640 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => { const r = el.getBoundingClientRect(); setBox({ w: r.width, h: r.height }); };
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return box;
}

export interface HeroAnimationProps {
  /** Called with the pasted brief (may be empty) when the visitor enters the workspace. */
  onEnter: (brief: string) => void;
  /** Smaller version for the split layout (animation left, sign-in right). */
  compact?: boolean;
}

export default function HeroAnimation({ onEnter, compact = false }: HeroAnimationProps) {
  const reduced = !!useReducedMotion();
  const rootRef = useRef<HTMLElement>(null);
  const vp = useBox(rootRef);
  const mobile = vp.w < 640;

  const [stage, setStage] = useState<Stage>("hook");
  const [showQuestion, setShowQuestion] = useState(true);
  const [skipped, setSkipped] = useState(false);
  const [run, setRun] = useState(0); // bumps on "Replay intro"
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const progress = useMotionValue(0); // tornado progress, 0 to 1

  useEffect(() => {
    progress.set(0);
    if (skipped) {
      setShowQuestion(false);
      setStage("lockup");
      return;
    }
    if (reduced) {
      setShowQuestion(false);
      setStage("lockup");
      return;
    }
    setStage("hook");
    setShowQuestion(true);
    const at = (ms: number, fn: () => void) => setTimeout(fn, ms);
    timers.current = [
      at(T.fragments, () => setStage("fragments")),
      at(T.questionOut, () => setShowQuestion(false)),
      at(T.tornado, () => setStage("tornado")),
      at(T.lockup, () => setStage("lockup")),
    ];
    return () => timers.current.forEach(clearTimeout);
  }, [reduced, progress, run, skipped]);

  // Drive the tornado
  useEffect(() => {
    if (stage !== "tornado") return;
    const controls = animate(progress, 1, { duration: TORNADO_SECONDS, ease: "linear" });
    return () => controls.stop();
  }, [stage, progress]);

  const enter = useCallback((brief: string) => onEnter(brief.trim()), [onEnter]);

  const intro = stage !== "lockup";
  const skip = () => { timers.current.forEach(clearTimeout); setSkipped(true); };
  const replay = () => { setSkipped(false); setRun((n) => n + 1); };
  return (
    <section ref={rootRef} className={`${compact ? "" : "br-canvas"} relative isolate h-[clamp(480px,calc(88svh-64px),780px)] w-full overflow-hidden`}>
      <h1 className="sr-only">BriefReady: zero-assumption project scoping</h1>

      {/* Once the opening animation has finished, soft colour bubbles drift behind the wordmark */}
      {stage === "lockup" && <BubbleField />}

      <div className="absolute inset-0">
        {/* Phase 1 */}
        <AnimatePresence>{showQuestion && <Question key="question" compact={compact} />}</AnimatePresence>
        {(stage === "hook" || stage === "fragments") && <OrbitGlyphs w={vp.w} h={vp.h} mobile={mobile} />}

        {/* Phases 2 and 3 */}
        {stage !== "lockup" && <Phrases stage={stage} progress={progress} w={vp.w} h={vp.h} mobile={mobile} />}

        {/* BriefReady appears where the tornado disappears, then glides up in phase 4 */}
        {stage === "tornado" && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <motion.div
              layoutId="br-wordmark"
              className={wordmarkClass(compact)}
              initial={{ opacity: 0, clipPath: "inset(0 100% 0 0)" }}
              animate={{ opacity: 1, clipPath: "inset(0 0% 0 0)" }}
              transition={{ duration: 0.9, delay: 1.3, ease: EASE }}
            >
              BriefReady
            </motion.div>
          </div>
        )}

        {/* Phase 4 */}
        {stage === "lockup" && <Lockup key={run} skipped={skipped} compact={compact} onEnter={enter} />}
      </div>

      {/* Scroll cue: appears once the intro has settled */}
      <AnimatePresence>
        {!intro && (
          <motion.button
            key="cue"
            type="button"
            onClick={() => (document.getElementById("how") ?? rootRef.current?.nextElementSibling)?.scrollIntoView({ behavior: "smooth" })}
            className="absolute bottom-3 left-1/2 z-10 hidden -translate-x-1/2 flex-col items-center sm:flex gap-1 px-4 py-1 text-[13px] font-semibold opacity-70 transition hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.7 }}
            transition={{ delay: skipped ? 0.4 : 3 }}
          >
            Scroll to see how it works
            <motion.svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden animate={{ y: [0, 5, 0] }} transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}>
              <path d="M4 7l5 5 5-5" stroke="var(--br-orange)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </motion.svg>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Skip intro while it plays; Replay intro once it has finished. Both sit at the bottom right. */}
      <button
        type="button"
        onClick={intro ? skip : replay}
        className="absolute bottom-3 right-4 z-10 rounded-full border border-[color:var(--br-line)] bg-[color:var(--br-surface)]/80 px-4 py-1.5 text-[13px] font-semibold backdrop-blur transition hover:border-[color:var(--br-orange)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--br-orange)] sm:right-8"
      >
        {intro ? "Skip intro" : "Replay intro"}
      </button>
    </section>
  );
}
