import { motion } from "framer-motion";

/**
 * Soft colour bubbles drifting slowly behind the hero text.
 * Every colour comes from the site palette (orange, coral, violet and their lighter tints), so it matches both themes.
 * Pure CSS motion (see .br-orb in globals.css); frozen when the visitor prefers reduced motion.
 */
interface Orb {
  size: number;        // % of the box width
  x: number; y: number; // centre, % of the box
  rgb: string;         // "r,g,b"
  a: number;           // peak opacity
  dur: number;         // seconds for one drift
  delay: number;       // negative = already mid-way when it appears
  move: [number, number, number, number, number, number]; // x1,y1,x2,y2,x3,y3 in % of the orb's own size
  grow: [number, number, number];
}

const ORBS: Orb[] = [
  { size: 96, x: 20, y: 34, rgb: "246,148,84",  a: 0.42, dur: 26, delay: 0,   move: [10, 8, -4, 16, -10, 4],  grow: [1.08, 0.96, 1.04] }, // coral
  { size: 80, x: 72, y: 62, rgb: "157,127,234", a: 0.36, dur: 31, delay: -9,  move: [-12, -6, 6, -16, 9, -3], grow: [0.94, 1.08, 1.0] },  // violet
  { size: 58, x: 38, y: 16, rgb: "242,100,48",  a: 0.28, dur: 22, delay: -4,  move: [13, 12, -8, 18, -13, 7], grow: [1.12, 0.92, 1.06] }, // orange
  { size: 66, x: 16, y: 78, rgb: "201,184,245", a: 0.40, dur: 28, delay: -14, move: [15, -9, 4, -18, -6, -4], grow: [1.0, 1.12, 0.94] }, // lavender
  { size: 50, x: 82, y: 18, rgb: "249,201,164", a: 0.40, dur: 24, delay: -7,  move: [-13, 10, 8, 18, -4, 9], grow: [1.08, 0.9, 1.03] }, // peach
  { size: 34, x: 68, y: 84, rgb: "242,100,48",  a: 0.22, dur: 19, delay: -2,  move: [-16, -14, 12, -22, 4, -8], grow: [1.18, 0.88, 1.08] }, // small orange
];

export default function BubbleField() {
  return (
    <motion.div
      aria-hidden
      className="br-bubbles pointer-events-none absolute inset-0 -z-10"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 1.8, ease: "easeOut" }}
    >
      {ORBS.map((o, i) => (
        <span
          key={i}
          className="br-orb"
          style={{
            width: `${o.size}%`,
            left: `${o.x - o.size / 2}%`,
            top: `${o.y}%`,
            marginTop: `-${o.size / 2}%`,
            "--orb": o.rgb,
            "--orb-a": o.a,
            "--dur": `${o.dur}s`,
            "--delay": `${o.delay}s`,
            "--x1": `${o.move[0]}%`, "--y1": `${o.move[1]}%`,
            "--x2": `${o.move[2]}%`, "--y2": `${o.move[3]}%`,
            "--x3": `${o.move[4]}%`, "--y3": `${o.move[5]}%`,
            "--s1": o.grow[0], "--s2": o.grow[1], "--s3": o.grow[2],
          } as React.CSSProperties}
        />
      ))}
    </motion.div>
  );
}
