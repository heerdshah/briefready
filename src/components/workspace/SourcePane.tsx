import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { InlineAudioBar } from "../../audio/InlineAudioBar";
import type { ReconcileStage } from "../../engine/reconcile";
import { redact } from "../../engine/redact";
import { spansOf, type Field, type Masked, type Msg, type ReplyReport, type Session } from "../../engine/types";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { Btn } from "./ui";

const SAMPLES = [
  "Build a modern website quickly",
  "Build a game like GTA 6 in 1 day",
  "I need an online store for my 3 products, under 4 pages, Razorpay please. My logo is ready. Budget \u20b920,000 by Friday. Call +91 98765 43210.",
];

const FLOWS: Record<string, string[]> = {
  [SAMPLES[0]]: ["5 pages, launch in two weeks, I will send the content and logo.", "Actually make it 12 pages and we need to launch tomorrow."],
  [SAMPLES[1]]: ["Okay, but I can wait 2 weeks for it.", "Let's say 3 months instead."],
  [SAMPLES[2]]: ["Actually can we do 7 pages? And I will send all the product photos myself.", "Also we need the store live by tomorrow."],
};

const REPLY_STAGES: { id: ReconcileStage; label: string }[] = [
  { id: "reading", label: "Reading client response" },
  { id: "matching", label: "Matching statements with existing requirements" },
  { id: "resolving", label: "Resolving previously missing decisions" },
  { id: "contradictions", label: "Checking for contradictions" },
  { id: "updating", label: "Updating the project brief" },
];
/** Same box look for the textarea and its highlight layer, so they line up exactly. */
const BOX = "w-full whitespace-pre-wrap [overflow-wrap:break-word] px-4 py-4 text-[16px] leading-[1.8]";
const FRAME =
  "relative rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] transition-[border-color,box-shadow] duration-200 focus-within:border-[color:var(--br-orange)] focus-within:shadow-[0_0_0_3px_rgba(242,100,48,0.1)]";

function groupsFor(text: string, msgId: string, fields: Field[]) {
  const groups = new Map<string, { start: number; end: number; fs: Field[] }>();
  fields.forEach((f) => {
    spansOf(f).forEach((sp) => {
      if (sp.msgId !== msgId || sp.end > text.length) return;
      const k = `${sp.start}-${sp.end}`;
      const g = groups.get(k) ?? { start: sp.start, end: sp.end, fs: [] };
      g.fs.push(f);
      groups.set(k, g);
    });
  });
  return [...groups.values()].sort((a, b) => a.start - b.start);
}

function renderMarks(text: string, msgId: string, fields: Field[], activeId: string | null, onPick?: (id: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let pos = 0;
  let markIdx = 0;
  groupsFor(text, msgId, fields).forEach((g) => {
    if (g.start < pos) return;
    if (g.start > pos) out.push(text.slice(pos, g.start));
    const status = g.fs.some((f) => f.status === "unclear") ? "unclear" : g.fs.every((f) => f.status === "confirmed") ? "confirmed" : "tbc";
    const active = g.fs.some((f) => f.id === activeId);
    const delayMs = Math.min(markIdx * 55, 440);
    markIdx += 1;
    out.push(
      <mark
        key={`${msgId}-${g.start}`}
        id={`span-${msgId}-${g.start}`}
        style={{ ["--mark-delay" as string]: `${delayMs}ms` }}
        className={`br-mark br-mark-reveal br-${status} ${active ? "br-active" : ""}`}
        onClick={onPick ? () => onPick(g.fs[0].id) : undefined}
        title={g.fs[0].label}
      >
        {text.slice(g.start, g.end)}
      </mark>,
    );
    pos = g.end;
  });
  out.push(text.slice(pos));
  return out;
}

function Protected({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[(?:PHONE|EMAIL|PRICE)_\d+\])/).map((p, i) =>
        /^\[(?:PHONE|EMAIL|PRICE)_\d+\]$/.test(p) ? <span key={i} className="rounded bg-[color:var(--br-ink)] px-1.5 py-0.5 font-mono text-[12px] text-[color:var(--br-on-ink)]">{p}</span> : p,
      )}
    </>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <p className="mb-1.5 text-[12px] font-bold tracking-[0.14em] text-[color:var(--br-ink)]/50">{children}</p>;
}

interface Props {
  session: Session | null;
  activeId: string | null;
  onPick: (id: string) => void;
  onAnalyze: (text: string) => void;
  analyzeError?: string | null;
  busy: boolean;
  replyStage: ReconcileStage | null;
  onReply: (text: string) => void;
  report: ReplyReport | null;
}

export default function SourcePane({ session, activeId, onPick, onAnalyze, analyzeError, busy, replyStage, onReply, report }: Props) {
  const analyzed = session?.messages[0]?.text ?? "";
  const [text, setText] = useState(analyzed);
  const [followUp, setFollowUp] = useState("");
  const [safe, setSafe] = useState(false);
  const [droppedAudioFile, setDroppedAudioFile] = useState<File | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  // when a brief is loaded, cleared, or re-analysed, the box shows that message
  useEffect(() => { setText(analyzed); }, [analyzed]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text, safe]);

  // the box always shows the original message; a translated brief keeps its English only in analysisText
  const edited = !!session && text !== analyzed;
  const showMarks = !!session && !edited && !session.analysisText;

  // clicking inside a highlighted phrase jumps to its item in the brief
  const pickAtCaret = () => {
    const el = ref.current;
    if (!el || !session || edited || session.analysisText || el.selectionStart !== el.selectionEnd) return;
    const p = el.selectionStart;
    const hit = groupsFor(text, "m0", session.fields).find((g) => p >= g.start && p < g.end);
    if (hit) onPick(hit.fs[0].id);
  };

  let acc: Masked[] = [];
  const masked = session ? session.messages.map((m) => { const r = redact(m.text, acc); acc = r.masked; return r.text; }) : [];
  const replies: Msg[] = session ? session.messages.slice(1) : [];
  const flow = Object.prototype.hasOwnProperty.call(FLOWS, analyzed) ? FLOWS[analyzed] : null;
  const used = (t: string) => replies.some((m) => m.text.trim() === t);

  const stageIdx = replyStage ? REPLY_STAGES.findIndex((s) => s.id === replyStage) : -1;
  const currentStage = stageIdx >= 0 ? REPLY_STAGES[stageIdx] : null;

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="br-display text-[22px] font-bold">Client message</h2>
        {session && (
          <motion.button
            type="button"
            whileTap={{ scale: 0.97 }}
            onClick={() => setSafe((v) => !v)}
            className="text-[13px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-violet)]"
          >
            {safe ? "Show original" : "Show protected view"}
          </motion.button>
        )}
      </div>
      <p className="mb-3 mt-1 text-[13px] leading-relaxed text-[color:var(--br-ink)]/60">
        {safe
          ? `This is all an AI service would ever see. ${session?.masked.length ?? 0} item${session?.masked.length === 1 ? "" : "s"} masked on your device.`
          : session
            ? "Click a highlighted phrase to jump to its item. Phone numbers, emails and prices are masked before analysis."
            : "Paste it exactly as it arrived. Phone numbers, emails and prices are masked on your device first."}
      </p>

      {safe && session ? (
        <motion.div
          key="protected"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
          className={FRAME}
        >
          <p className={BOX}><Protected text={masked[0]} /></p>
        </motion.div>
      ) : (
        <div className={FRAME}>
          <div aria-hidden className={`${BOX} pointer-events-none absolute inset-0 overflow-hidden`}>
            {showMarks ? renderMarks(text, "m0", session!.fields, activeId) : text}
            {"\u200b"}
          </div>
          <textarea
            ref={ref}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onClick={pickAtCaret}
            onDragOver={(e) => { if (e.dataTransfer.files?.length) e.preventDefault(); }}
            onDrop={(e) => { const f = e.dataTransfer.files?.[0]; if (f) { e.preventDefault(); setDroppedAudioFile(f); } }}
            placeholder="Build a modern website quickly..."
            aria-label="Client message"
            spellCheck={false}
            className={`${BOX} relative block min-h-[150px] resize-none overflow-hidden bg-transparent text-transparent caret-[color:var(--br-ink)] outline-none selection:bg-[rgba(242,100,48,0.25)] placeholder:text-[color:var(--br-ink)]/40`}
          />
        </div>
      )}

      {!safe && session?.analysisText && !edited && (
        <div className="mt-3 rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-cream)]/60 px-4 py-3">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-[color:var(--br-ink)]/55">English translation (used for the brief)</p>
          <p className="mt-1 whitespace-pre-wrap text-[14.5px] leading-relaxed text-[color:var(--br-ink)]">{session.analysisText}</p>
        </div>
      )}

      {!safe && (
        <InlineAudioBar
          disabled={busy}
          externalFile={droppedAudioFile}
          onExternalFileHandled={() => setDroppedAudioFile(null)}
          onTranscribed={(english) => setText((prev) => (prev.trim() ? `${prev.trim()} ${english}` : english))}
        />
      )}

      {analyzeError && (
        <p role="alert" className="mt-3 rounded-lg bg-[rgba(185,116,27,0.12)] px-3.5 py-2.5 text-[13.5px] font-medium text-[color:var(--br-amber)]">
          {analyzeError}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
        {!session && <Btn disabled={!text.trim() || busy} busy={busy && !replyStage} onClick={() => onAnalyze(text)}>{busy && !replyStage ? "Analyzing..." : "Analyze message"}</Btn>}
        {edited && <Btn disabled={!text.trim() || busy} busy={busy && !replyStage} onClick={() => onAnalyze(text)}>{busy && !replyStage ? "Re-analyzing..." : "Re-analyze"}</Btn>}
        {edited && <span className="text-[12.5px] text-[color:var(--br-ink)]/55">Edited. Re-analyzing starts a new brief and clears follow-ups.</span>}
        <AnimatePresence>
          {showMarks && !safe && (
            <motion.ul
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
              className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[color:var(--br-ink)]/65"
            >
              <li><mark className="br-mark br-confirmed">Confirmed</mark></li>
              <li><mark className="br-mark br-unclear">Unclear</mark></li>
              <li><mark className="br-mark br-tbc">Raises decisions</mark></li>
            </motion.ul>
          )}
        </AnimatePresence>
      </div>

      {!session && (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.fast, delay: 0.08, ease: EASE_SMOOTH }}
          className="mt-6"
        >
          <Label>TRY AN EXAMPLE</Label>
          <ul className="space-y-2">
            {SAMPLES.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => setText(s)}
                  className="text-left text-[14px] leading-snug underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-150 hover:decoration-[color:var(--br-violet)] active:opacity-75"
                >
                  {s}
                </button>
              </li>
            ))}
          </ul>
        </motion.div>
      )}

      {/* Follow-ups live right under the message, not in another tab */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.fast, delay: 0.14, ease: EASE_SMOOTH }}
        className="mt-9"
      >
        <h2 className="br-display text-[22px] font-bold">Follow-up from client</h2>
        <p className="mb-3 mt-1 text-[13px] leading-relaxed text-[color:var(--br-ink)]/60">
          Paste only the client&apos;s reply. Answered items move to Confirmed, and contradictions are flagged, never overwritten.
        </p>

        <AnimatePresence initial={false}>
          {replies.map((m, i) => (
            <motion.article
              key={m.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
              className="mb-3"
            >
              <Label>{`REPLY ${i + 1}`}</Label>
              <div className={FRAME}>
                <p className={BOX}>{safe ? <Protected text={masked[i + 1]} /> : renderMarks(m.text, m.id, session!.fields, activeId, onPick)}</p>
              </div>
            </motion.article>
          ))}
        </AnimatePresence>

        <textarea
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
          disabled={!session || busy}
          rows={3}
          placeholder={session ? 'e.g. "5 pages, launch in two weeks, I will send the content and logo."' : "Available after you analyze the first message."}
          aria-label="Client follow-up reply"
          className={`${FRAME} ${BOX} block resize-none text-[15px] outline-none focus:border-[color:var(--br-orange)] focus:shadow-[0_0_0_3px_rgba(242,100,48,0.1)] disabled:bg-transparent disabled:opacity-60`}
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Btn
            disabled={!session || !followUp.trim() || busy}
            busy={!!replyStage}
            onClick={() => { onReply(followUp); setFollowUp(""); }}
          >
            {replyStage ? "Updating brief..." : "Update brief"}
          </Btn>
        </div>

        <AnimatePresence>
          {currentStage && (
            <motion.div
              key="reply-stages"
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, height: 0, y: 4 }}
              animate={{ opacity: 1, height: "auto", y: 0 }}
              exit={{ opacity: 0, height: 0, y: -2 }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
              className="overflow-hidden"
            >
              <div className="mt-3 rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)]/80 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <div className="min-w-0 flex-1">
                    <AnimatePresence mode="wait">
                      <motion.span
                        key={currentStage.id}
                        initial={{ opacity: 0, y: 5, filter: "blur(2px)" }}
                        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                        exit={{ opacity: 0, y: -5, filter: "blur(2px)" }}
                        transition={{ duration: DUR.quick, ease: "easeInOut" }}
                        className="t-think-shimmer block font-semibold"
                        data-text={`${currentStage.label}...`}
                      >
                        {currentStage.label}...
                      </motion.span>
                    </AnimatePresence>
                  </div>
                  <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[color:var(--br-ink)]/50">
                    {stageIdx + 1}/{REPLY_STAGES.length}
                  </span>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-[color:var(--br-line)]" aria-hidden>
                  <motion.div
                    initial={{ width: "0%" }}
                    animate={{ width: `${((stageIdx + 1) / REPLY_STAGES.length) * 100}%` }}
                    transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
                    className="h-full rounded-full bg-[color:var(--br-orange)]"
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {session && flow && (
          <div className="mt-6">
            <Label>TRY A FOLLOW-UP</Label>
            <ol className="space-y-2">
              {flow.map((t, i) => (
                <li key={t} className="flex gap-3">
                  <span className="br-display w-5 shrink-0 text-[15px] font-bold" style={{ color: i % 2 ? "var(--br-violet)" : "var(--br-orange)" }}>{i + 1}</span>
                  <div className="min-w-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setFollowUp(t)}
                      className={`text-left text-[14px] leading-snug underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-150 hover:decoration-[color:var(--br-violet)] active:opacity-75 ${used(t) ? "text-[color:var(--br-ink)]/45" : ""}`}
                    >
                      {t}
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}

        <AnimatePresence mode="wait">
          {report && (
            <motion.div
              key={`${replies.length}-${report.promoted.length}-${report.conflicts}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR.fast, ease: EASE_SMOOTH }}
              className={`mt-4 text-[14px] leading-relaxed ${
                report.conflicts > 0 ? "rounded-xl border-l-2 border-[color:var(--br-amber)] bg-[rgba(246,148,84,0.1)] px-3.5 py-2.5" : ""
              }`}
              role="status"
            >
              {report.details.length > 0 ? (
                <>
                  <p className="font-semibold">Moved to Confirmed:</p>
                  <ul className="mt-1 space-y-1">
                    {report.details.map((d, i) => (
                      <motion.li
                        key={d.label}
                        initial={{ opacity: 0, x: -4 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: DUR.fast, delay: Math.min(i * 0.04, 0.2), ease: EASE_SMOOTH }}
                      >
                        <span className="font-semibold" style={{ color: "var(--br-green)" }}>{d.label}</span>: {d.value}
                        <span className="text-[color:var(--br-ink)]/55"> from &ldquo;{d.quote}&rdquo;</span>
                      </motion.li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>Nothing in that reply could be confirmed without guessing. Try one answer at a time (for example &ldquo;5 pages&rdquo;, &ldquo;by Friday&rdquo;, &ldquo;I will send the content&rdquo;), or confirm items yourself in the Brief.</p>
              )}
              {report.conflicts > 0 && <p className="mt-2 font-semibold" style={{ color: "var(--br-amber)" }}>The client changed {report.conflicts} earlier answer{report.conflicts === 1 ? "" : "s"}. You are asked whether to update, so nothing is overwritten silently.</p>}
              {report.ai && <p className="mt-2 text-[color:var(--br-ink)]/60">AI assistant read this reply: {report.ai.accepted} finding{report.ai.accepted === 1 ? "" : "s"} used, every quote checked against the client&apos;s actual words{report.ai.rejected > 0 ? ` (${report.ai.rejected} unverifiable finding${report.ai.rejected === 1 ? "" : "s"} discarded)` : ""}.</p>}
              <p className="mt-2 text-[color:var(--br-ink)]/60">{report.remaining} item{report.remaining === 1 ? "" : "s"} still open.</p>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
