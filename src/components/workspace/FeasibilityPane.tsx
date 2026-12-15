import { AnimatePresence, motion } from "framer-motion";
import type { Alert } from "../../engine/types";
import { DUR, EASE_SMOOTH, staggerDelay } from "../../lib/motion";
import { Btn, H } from "./ui";

export default function FeasibilityPane({ alerts, onDismiss }: { alerts: Alert[]; onDismiss: (id: string) => void }) {
  if (alerts.length === 0) {
    return (
      <div>
        <H hint="Checks delivery timing, scope commitments, and constraints in the brief. No costs or assumptions are invented.">Feasibility check</H>
        <p className="text-[16px] font-semibold">No feasibility or delivery risks detected.</p>
      </div>
    );
  }
  return (
    <div>
      <H hint="Flags delivery timing, open-ended scope, and constraints that need a decision. Nothing here has been assumed or priced.">Feasibility check</H>
      <div className="space-y-10">
        <AnimatePresence initial={false}>
          {alerts.map((a) => (
            <motion.article
              key={a.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6, transition: { duration: DUR.quick, ease: EASE_SMOOTH } }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
              className="border-t border-[color:var(--br-line)] pt-6"
            >
              <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-amber)]">
                {a.risk
                  ? `${a.risk.level.toUpperCase()} ${a.risk.category.toUpperCase()} RISK · ${a.risk.certainty === "confirmed" ? "CONFIRMED CONTRADICTION" : "UNVERIFIED, NEEDS DETAILS"}`
                  : "NEEDS A DECISION"}
              </p>
              <h4 className="br-display mt-1.5 text-[28px] font-bold">{a.title}</h4>
              <p className="mt-3 max-w-[62ch] text-[15.5px] leading-relaxed">{a.detail}</p>

              {a.facts && a.facts.length > 0 && (
                <dl className="mt-6 grid gap-x-10 gap-y-4 sm:grid-cols-2">
                  {a.facts.map((f, idx) => (
                    <motion.div
                      key={f.label}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: DUR.fast, delay: staggerDelay(idx, 0.16), ease: EASE_SMOOTH }}
                      className="border-l-2 border-[color:var(--br-coral)] pl-4"
                    >
                      <dt className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">{f.label.toUpperCase()}</dt>
                      <dd className="mt-1 text-[17px] font-semibold">{f.value}</dd>
                    </motion.div>
                  ))}
                </dl>
              )}

              {a.risk && (
                <div className="mt-6 grid gap-x-10 gap-y-5 sm:grid-cols-2">
                  <div>
                    <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">INFORMATION NEEDED</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-[14.5px] leading-relaxed">
                      {a.risk.needed.map((n) => <li key={n}>{n}</li>)}
                    </ul>
                  </div>
                  <div>
                    <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">ASK THE CLIENT (ADDED TO CLARIFY)</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-[14.5px] leading-relaxed">
                      {a.risk.questions.map((q) => <li key={q}>{q}</li>)}
                    </ul>
                  </div>
                </div>
              )}

              <p className="mb-1 mt-8 text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">WHAT YOU CAN DO</p>
              <ol className="border-b border-[color:var(--br-line)]">
                {a.options.map((o, i) => (
                  <motion.li
                    key={o}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: DUR.fast, delay: staggerDelay(i, 0.2), ease: EASE_SMOOTH }}
                    className="flex gap-5 border-t border-[color:var(--br-line)] py-4"
                  >
                    <span className="br-display w-8 shrink-0 text-[26px] font-bold" style={{ color: i % 2 ? "var(--br-violet)" : "var(--br-orange)" }}>{i + 1}</span>
                    <div>
                      <p className="text-[16.5px] font-bold">{o}</p>
                      {a.optionDetails?.[i] && <p className="mt-1 max-w-[58ch] text-[14.5px] leading-relaxed text-[color:var(--br-ink)]/70">{a.optionDetails[i]}</p>}
                    </div>
                  </motion.li>
                ))}
              </ol>
              <div className="mt-4">
                <Btn kind="text" onClick={() => onDismiss(a.id)}>Dismiss this warning</Btn>
              </div>
            </motion.article>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}