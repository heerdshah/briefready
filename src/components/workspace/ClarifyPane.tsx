import { motion } from "framer-motion";
import { useRef, useState } from "react";
import type { Session } from "../../engine/types";
import { DUR, EASE_SMOOTH, staggerDelay } from "../../lib/motion";
import MessageDraft, { type Draft } from "./MessageDraft";
import { H } from "./ui";

export default function ClarifyPane({ session, draft }: { session: Session; draft: Draft }) {
  const listRef = useRef<HTMLDivElement>(null);
  const msgRef = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState(false);
  const proposed = session.suggestions.filter((s) => s.state === "proposed").length;

  // every tick or untick takes the user to the message, so the link between them is obvious
  const toggle = (id: string, on: boolean) => {
    draft.setPicked((p) => ({ ...p, [id]: on }));
    setFlash(true);
    setTimeout(() => setFlash(false), 1100);
    requestAnimationFrame(() => msgRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <div>
      <div ref={listRef} className="scroll-mt-24">
        <H hint="Tick the items to ask about. The message below rewrites itself every time you tick or untick.">What to ask the client</H>
        {draft.open.length === 0 ? (
          <p className="text-[14px] text-[color:var(--br-ink)]/55">Nothing left to ask. Everything is confirmed.</p>
        ) : (
          <ul className="border-b border-[color:var(--br-line)]">
            {draft.open.map((f, i) => {
              const checked = draft.picked[f.id] ?? i < 6;
              return (
                <motion.li
                  key={f.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: DUR.fast, delay: staggerDelay(i, 0.24), ease: EASE_SMOOTH }}
                  className="border-t border-[color:var(--br-line)] transition-colors duration-150 hover:bg-[rgba(var(--br-ink-rgb),0.025)]"
                >
                  <label className="flex cursor-pointer items-start gap-3 px-2 py-3">
                    <span className="relative mt-[3px] inline-flex h-4 w-4 shrink-0 items-center justify-center">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => toggle(f.id, e.target.checked)}
                        className="peer sr-only"
                      />
                      <span
                        data-checked={checked ? "true" : "false"}
                        style={{ ["--check-len" as string]: "14" }}
                        className={`t-check grid h-4 w-4 place-items-center rounded-[4px] border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[color:var(--br-orange)] ${
                          checked
                            ? "border-[color:var(--br-orange)] bg-[color:var(--br-orange)] text-white"
                            : "border-[color:var(--br-ink)]/35 bg-[color:var(--br-surface)] text-[color:var(--br-surface)]"
                        }`}
                        aria-hidden
                      >
                        <svg width="10" height="10" viewBox="0 0 10.1668 10.1668" fill="none">
                          <path d="M1 5.52L3.92 9.17L9.17 1" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    </span>
                    <span className="text-[14.5px] leading-snug">
                      <span className="mr-2 text-[12px] font-bold text-[color:var(--br-ink)]/40">{i + 1}</span>
                      {f.ask}
                    </span>
                  </label>
                </motion.li>
              );
            })}
          </ul>
        )}
      </div>

      <div ref={msgRef} className={`mt-2 scroll-mt-24 rounded-3xl p-2 transition-shadow duration-500 ${flash ? "shadow-[0_0_0_3px_var(--br-orange)]" : "shadow-[0_0_0_3px_transparent]"}`}>
        <H hint={proposed > 0 ? `Includes ${proposed} suggestion${proposed === 1 ? "" : "s"} you proposed in Scope tools.` : "Ready to copy and send."}>Message to the client</H>
        {draft.ids.length > 0 ? (
          <MessageDraft draft={draft} />
        ) : (
          <p className="text-[14px] text-[color:var(--br-ink)]/55">Tick at least one item above and the message appears here.</p>
        )}
        <button type="button" onClick={() => listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })} className="mt-3 text-[13px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-orange)]">
          Back to the questions
        </button>
      </div>
    </div>
  );
}
