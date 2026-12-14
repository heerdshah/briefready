import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef } from "react";
import { taskWhatIfs } from "../../engine/context";
import type { Session } from "../../engine/types";
import { DUR, EASE_SMOOTH, staggerDelay } from "../../lib/motion";
import MessageDraft, { type Draft } from "./MessageDraft";
import { Btn, H } from "./ui";

interface Props {
  session: Session;
  draft: Draft;
  whatIfs: string[];
  onWhatIfsChange: (next: string[]) => void;
  onPropose: (id: string) => void;
  onWithdraw: (id: string) => void;
  onClientConfirmed: (id: string) => void;
}

export default function ToolsPane({ session, draft, whatIfs: on, onWhatIfsChange: setOn, onPropose, onWithdraw, onClientConfirmed }: Props) {
  const scenarios = taskWhatIfs(session);
  const impacts = scenarios.filter((w) => on.includes(w.id)).flatMap((w) => w.impacts);
  const groups = [...new Set(impacts.map((i) => i[0]))].map((g) => ({ g, items: [...new Set(impacts.filter((i) => i[0] === g).map((i) => i[1]))] }));
  const proposed = session.suggestions.filter((x) => x.state === "proposed");
  const anchor = useRef<HTMLDivElement>(null);
  const prev = useRef(proposed.length);
  useEffect(() => {
    // after "Propose to client", bring the drafted message into view
    if (proposed.length > prev.current) anchor.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    prev.current = proposed.length;
  }, [proposed.length]);
  const label = (key: string) => session.fields.find((f) => f.key === key)?.label ?? key;

  return (
    <div>
      <H hint="Industry suggestions live here. They never enter your brief unless the client agrees. Propose to client drafts a message with the suggestion in it, right below.">Assumption firewall</H>
      {session.suggestions.length === 0 ? (
        <p className="text-[14px] text-[color:var(--br-ink)]/55">No suggestions right now.</p>
      ) : (
        <ul className="border-b border-[color:var(--br-line)]">
          <AnimatePresence initial={false}>
            {session.suggestions.map((s, n) => (
              <motion.li
                key={s.id}
                layout="position"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4, transition: { duration: DUR.quick, ease: EASE_SMOOTH } }}
                transition={{ duration: DUR.fast, delay: staggerDelay(n, 0.2), ease: EASE_SMOOTH }}
                className="flex flex-wrap items-start justify-between gap-3 border-t border-[color:var(--br-line)] px-2 py-4 transition-colors duration-150 hover:bg-[rgba(var(--br-ink-rgb),0.02)]"
              >
                <div className="min-w-0 max-w-[44ch]">
                  <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-violet-deep)]">SUGGESTION {n + 1}{s.state === "proposed" ? " \u00b7 PROPOSED TO CLIENT" : ""} &middot; {label(s.field).toUpperCase()}</p>
                  <p className="mt-1 text-[14.5px] leading-snug">{s.text}</p>
                </div>
                <div className="flex gap-4">
                  {s.state === "quarantined" ? (
                    <Btn kind="text" onClick={() => onPropose(s.id)}>Propose to client</Btn>
                  ) : (
                    <>
                      <Btn kind="text" onClick={() => onClientConfirmed(s.id)}>Client confirmed</Btn>
                      <Btn kind="text" onClick={() => onWithdraw(s.id)}>Withdraw</Btn>
                    </>
                  )}
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}

      <AnimatePresence>
        {draft.showProposal && (
          <motion.div
            ref={anchor}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            className="scroll-mt-24"
          >
            <H>Your message to the client</H>
            <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-violet-deep)]">ADDED TO THE MESSAGE</p>
            {proposed.length === 0 ? (
              <p className="mb-4 mt-1 text-[14px] text-[color:var(--br-ink)]/55">No suggestions are added right now. Click Propose to client on a suggestion above to add one.</p>
            ) : (
              <ul className="mb-4 mt-1 space-y-1 text-[14.5px]">
                {proposed.map((p) => <li key={p.id}>&bull; {p.text}</li>)}
              </ul>
            )}
            <MessageDraft draft={draft} />
          </motion.div>
        )}
      </AnimatePresence>

      <H hint="Try a change during a call and see what it would touch. No prices or timelines are invented.">What-if scope simulator</H>
      <div className="flex flex-wrap gap-2">
        {scenarios.map((w, i) => (
          <motion.button
            key={w.id}
            type="button"
            whileTap={{ scale: 0.96 }}
            aria-pressed={on.includes(w.id)}
            onClick={() => setOn(on.includes(w.id) ? on.filter((x) => x !== w.id) : [...on, w.id])}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.fast, delay: staggerDelay(i, 0.24), ease: EASE_SMOOTH }}
            className={`rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors duration-150 ${on.includes(w.id) ? "border-[color:var(--br-ink)] bg-[color:var(--br-ink)] text-[color:var(--br-on-ink)]" : "border-[color:var(--br-line)] bg-[color:var(--br-surface)] hover:border-[color:var(--br-orange)]"}`}
          >
            {w.label}
          </motion.button>
        ))}
      </div>
      <AnimatePresence>
        {groups.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            className="mt-5 grid gap-x-8 gap-y-4 sm:grid-cols-2"
          >
            {groups.map((x) => (
              <motion.div key={x.g} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.fast }}>
                <p className="text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">{x.g.toUpperCase()}</p>
                <ul className="mt-1 space-y-1 text-[14px]">{x.items.map((i) => <li key={i}>{i}</li>)}</ul>
              </motion.div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
