import type { Transition, Variants } from "framer-motion";

/** Shared easing & duration scale aligned with transitions.dev motion tokens. */
export const EASE_SMOOTH: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const EASE_BOUNCE: [number, number, number, number] = [0.34, 1.36, 0.64, 1];

export const DUR = {
  stagger: 0.04,
  micro: 0.08,
  quick: 0.15,
  fast: 0.25,
  medium: 0.35,
  slow: 0.4,
  verySlow: 0.5,
} as const;

export const TRANSITION_SMOOTH: Transition = {
  duration: DUR.fast,
  ease: EASE_SMOOTH,
};

export const TRANSITION_PANEL: Transition = {
  duration: DUR.medium,
  ease: EASE_SMOOTH,
};

export const TRANSITION_TAB_CONTENT: Transition = {
  duration: 0.22,
  ease: EASE_SMOOTH,
};

export const tabContentVariants: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: TRANSITION_TAB_CONTENT },
  exit: { opacity: 0, y: -4, transition: { duration: DUR.quick, ease: EASE_SMOOTH } },
};

export const modalBackdropVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: DUR.fast, ease: EASE_SMOOTH } },
  exit: { opacity: 0, transition: { duration: DUR.quick, ease: EASE_SMOOTH } },
};

export const modalSurfaceVariants: Variants = {
  initial: { opacity: 0, scale: 0.96, y: 6 },
  animate: { opacity: 1, scale: 1, y: 0, transition: { duration: DUR.fast, ease: EASE_SMOOTH } },
  exit: { opacity: 0, scale: 0.96, y: 4, transition: { duration: DUR.quick, ease: EASE_SMOOTH } },
};

export const toastVariants: Variants = {
  initial: { opacity: 0, y: 16, scale: 0.97, filter: "blur(2px)" },
  animate: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)", transition: { duration: DUR.medium, ease: EASE_SMOOTH } },
  exit: { opacity: 0, y: 10, scale: 0.97, filter: "blur(2px)", transition: { duration: DUR.fast, ease: EASE_SMOOTH } },
};

export const staggerDelay = (index: number, cap = 0.28) => Math.min(index * DUR.stagger, cap);

