import { animate, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { EASE_SMOOTH } from "../../lib/motion";

/**
 * Counts smoothly from 0 on first mount (analysis load), then from the
 * previous value to the new value on updates without ever resetting to 0.
 * Fires a subtle completion pulse once the target settles.
 */
export function AnimatedScore({ value, suffix = "%" }: { value: number; suffix?: string }) {
  const reduced = !!useReducedMotion();
  const [display, setDisplay] = useState(() => (reduced ? value : 0));
  const [pulseKey, setPulseKey] = useState(0);
  const currentRef = useRef(reduced ? value : 0);
  const hasSettledRef = useRef(false);

  useEffect(() => {
    if (reduced) {
      currentRef.current = value;
      setDisplay(value);
      return;
    }
    const from = currentRef.current;
    if (from === value && hasSettledRef.current) return;

    const controls = animate(from, value, {
      duration: hasSettledRef.current ? 0.55 : 0.75,
      ease: EASE_SMOOTH,
      onUpdate: (latest) => {
        const rounded = Math.round(latest);
        currentRef.current = rounded;
        setDisplay(rounded);
      },
      onComplete: () => {
        currentRef.current = value;
        setDisplay(value);
        hasSettledRef.current = true;
        setPulseKey((k) => k + 1);
      },
    });
    return () => controls.stop();
  }, [value, reduced]);

  if (reduced) {
    return (
      <span className="inline-block tabular-nums">
        {value}
        {suffix}
      </span>
    );
  }

  return (
    <motion.span
      key={pulseKey}
      initial={pulseKey > 0 ? { scale: 1 } : false}
      animate={pulseKey > 0 ? { scale: [1, 1.035, 1] } : undefined}
      transition={{ duration: 0.28, ease: EASE_SMOOTH }}
      className="inline-block origin-left tabular-nums"
    >
      {display}
      {suffix}
    </motion.span>
  );
}

/**
 * transitions.dev "Number subtle change":
 * Only changed digits cross-fade vertically in place, rising when the value
 * increases and falling when it decreases.
 */
export function SubtleNumber({ value, className = "" }: { value: number; className?: string }) {
  const reduced = !!useReducedMotion();
  const prevRef = useRef(value);
  const [anim, setAnim] = useState<{ prev: string; curr: string; dir: 1 | -1; tick: number }>(() => ({
    prev: String(value),
    curr: String(value),
    dir: 1,
    tick: 0,
  }));

  useEffect(() => {
    const prev = prevRef.current;
    if (prev === value) return;
    const dir: 1 | -1 = value >= prev ? 1 : -1;
    prevRef.current = value;
    setAnim((s) => ({
      prev: String(prev),
      curr: String(value),
      dir,
      tick: s.tick + 1,
    }));
  }, [value]);

  if (reduced || anim.tick === 0) {
    return <span className={`tabular-nums ${className}`}>{value}</span>;
  }

  const sameLength = anim.prev.length === anim.curr.length;

  return (
    <span
      key={anim.tick}
      aria-label={anim.curr}
      className={`t-subtle-number is-animating ${className}`}
      style={{ ["--subtle-dir" as string]: String(anim.dir) }}
    >
      {[...anim.curr].map((ch, i) => {
        if (sameLength && anim.prev[i] === ch) {
          return <span key={`s-${i}`}>{ch}</span>;
        }
        return (
          <span key={`d-${i}`} className="t-subtle-slot">
            {sameLength && (
              <span className="t-subtle-old" aria-hidden="true">
                {anim.prev[i]}
              </span>
            )}
            <span className="t-subtle-new">{ch}</span>
          </span>
        );
      })}
    </span>
  );
}

