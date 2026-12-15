import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { briefMarkdown, buildPrompt, definitionOfDone, matrix, type Tool } from "../../engine/compose";
import type { Session, Source } from "../../engine/types";
import { DUR, EASE_SMOOTH, modalBackdropVariants, modalSurfaceVariants, staggerDelay } from "../../lib/motion";
import { Btn, CopyBtn, H, Tabs } from "./ui";

interface Props {
  session: Session;
  open: number;
  tool: Tool;
  onToolChange: (t: Tool) => void;
  prompt: string | null;
  onPromptChange: (p: string | null) => void;
  onConfirm: (id: string, value: string, source: Source) => void;
  onReopen: (id: string) => void;
  onGoClarify: () => void;
}

export default function DeliverPane({ session, open, tool, onToolChange: setTool, prompt, onPromptChange: setPrompt, onConfirm, onReopen, onGoClarify }: Props) {
  const [gate, setGate] = useState(false);
  const dod = definitionOfDone(session);
  const md = briefMarkdown(session);
  const checklist = dod.map((d) => `[ ] ${d.text}`).join("\n");
  const tools: Tool[] = ["v0", "Lovable", "Cursor", "ChatGPT"];

  const generate = () => setPrompt(buildPrompt(session, tool));

  useEffect(() => {
    if (!gate) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setGate(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gate]);

  return (
    <div>
      <H hint="Set from the message, a reply, or by you. Anything unset stays To be confirmed.">Who provides what</H>
      <ul className="border-b border-[color:var(--br-line)]">
        {matrix(session).map((f, i) => {
          const cur = f.status === "confirmed" ? f.value : "tbc";
          return (
            <motion.li
              key={f.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: DUR.fast, delay: staggerDelay(i, 0.2), ease: EASE_SMOOTH }}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--br-line)] px-2 py-3 transition-colors duration-150 hover:bg-[rgba(var(--br-ink-rgb),0.02)]"
            >
              <span className="text-[14.5px] font-semibold">{f.label}</span>
              <span role="group" aria-label={`${f.label} provider`} className="flex gap-4 text-[13.5px]">
                {(["Client", "Builder", "tbc"] as const).map((o) => {
                  const selected = cur === o;
                  return (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => (o === "tbc" ? onReopen(f.id) : onConfirm(f.id, o, "manual"))}
                      className={`relative pb-0.5 font-semibold transition-colors duration-150 active:scale-[0.97] ${
                        selected ? "text-[color:var(--br-ink)]" : "text-[color:var(--br-ink)]/45 hover:text-[color:var(--br-ink)]"
                      }`}
                    >
                      {o === "tbc" ? "To be confirmed" : o}
                      {selected && (
                        <motion.span
                          layoutId={`provider-underline-${f.id}`}
                          transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                          aria-hidden
                          className="absolute inset-x-0 bottom-0 h-[2px] rounded-full"
                          style={{ background: o === "tbc" ? "var(--br-violet)" : "var(--br-green)" }}
                        />
                      )}
                    </button>
                  );
                })}
              </span>
            </motion.li>
          );
        })}
      </ul>

      <H hint="Compiled only from what is confirmed. Open slots stay visible.">YOUR PROJECT IS COMPLETE WHEN:</H>
      <ul className="space-y-2">
        {dod.map((d, i) => (
          <motion.li
            key={d.text}
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: DUR.fast, delay: staggerDelay(i, 0.2), ease: EASE_SMOOTH }}
            className="flex items-start gap-3 text-[14.5px]"
          >
            <svg viewBox="0 0 16 16" className="mt-[3px] h-4 w-4 shrink-0" fill="none" stroke={d.tbc ? "var(--br-amber)" : "var(--br-green)"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>
            <span className={d.tbc ? "text-[color:var(--br-amber)]" : ""}>{d.text}</span>
          </motion.li>
        ))}
      </ul>

      <H hint="One click, no integrations.">Export</H>
      <div className="flex flex-wrap gap-6">
        <CopyBtn text={md} label="Copy brief (Markdown)" />
        <CopyBtn text={checklist} label="Copy checklist" />
      </div>

      <H hint="Built only from confirmed facts, with strict placeholder rules.">Build prompt</H>
      <Tabs tabs={tools.map((t) => ({ id: t, label: t }))} value={tool} onChange={(t) => { setTool(t); setPrompt(null); }} />
      <div className="mt-4">
        <Btn onClick={() => (open > 0 ? setGate(true) : generate())}>Generate build prompt</Btn>
      </div>
      <AnimatePresence>
        {prompt && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
            className="mt-4"
          >
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-4 font-mono text-[12.5px] leading-relaxed">{prompt}</pre>
            <div className="mt-2"><CopyBtn text={prompt} label="Copy prompt" /></div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {gate && (
          <motion.div
            variants={modalBackdropVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            onClick={(e) => { if (e.target === e.currentTarget) setGate(false); }}
            className="fixed inset-0 z-50 grid place-items-center bg-[rgba(var(--br-ink-rgb),0.35)] p-5 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="gate-title"
          >
            <motion.div
              variants={modalSurfaceVariants}
              className="w-full max-w-[460px] rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)] p-6 shadow-2xl"
            >
              <h3 id="gate-title" className="br-display text-[26px] font-bold">Not ready to hand off</h3>
              <p className="mt-3 text-[14.5px] leading-relaxed">
                {open} item{open === 1 ? " is" : "s are"} still unconfirmed. External AI builders are outside BriefReady&apos;s control and will very likely make their own assumptions about them.
                We recommend confirming with the client first.
              </p>
              <p className="mt-2 text-[13.5px] text-[color:var(--br-ink)]/60">If you continue, the prompt marks every open item as TO BE CONFIRMED and tells the tool not to guess.</p>
              <div className="mt-6 flex flex-wrap items-center gap-5">
                <Btn onClick={() => { setGate(false); onGoClarify(); }}>Go back and clarify</Btn>
                <Btn kind="text" onClick={() => { setGate(false); generate(); }}>Generate anyway with placeholders</Btn>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
