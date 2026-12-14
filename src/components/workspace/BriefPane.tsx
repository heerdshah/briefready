import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useEffect, useState } from "react";
import type { Field, Session, Source } from "../../engine/types";
import { DUR, EASE_SMOOTH, staggerDelay } from "../../lib/motion";
import { SubtleNumber } from "./AnimatedNumber";
import { Chip, SRC, ST } from "./ui";

interface Props {
  session: Session;
  activeId: string | null;
  onActivate: (id: string) => void;
  onConfirm: (id: string, value: string, source: Source) => void;
  onReopen: (id: string) => void;
  staggerRows?: boolean;
  flashIds?: Record<string, number>;
}

const LINK = "text-[12.5px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-orange)]";

function Chevron({ open }: { open: boolean }) {
  return (
    <span className="t-acc-chevron mt-[3px] shrink-0 text-[color:var(--br-ink)]/55" data-open={open ? "true" : "false"} aria-hidden>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path d="M4 6.5L8 10.5L12 6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function Row({
  f,
  index,
  active,
  staggerRows,
  flashTick,
  onActivate,
  onConfirm,
  onReopen,
}: {
  f: Field;
  index: number;
  active: boolean;
  staggerRows?: boolean;
  flashTick?: number;
  onActivate: () => void;
  onConfirm: (v: string, s: Source) => void;
  onReopen: () => void;
}) {
  const [mode, setMode] = useState<"custom" | "edit" | null>(null);
  const [draft, setDraft] = useState("");
  const [flashing, setFlashing] = useState(false);
  const st = ST[f.status];
  const quotes = (f.quotes?.length ? f.quotes : f.quote ? [f.quote] : []).filter((q) => q !== f.value);

  useEffect(() => { if (!active) setMode(null); }, [active]);
  useEffect(() => {
    if (!flashTick) return;
    setFlashing(true);
    const id = setTimeout(() => setFlashing(false), 1100);
    return () => clearTimeout(id);
  }, [flashTick]);

  const open = (m: "custom" | "edit") => { setDraft(m === "edit" ? f.value ?? "" : ""); setMode(m); };
  const save = () => { if (draft.trim()) { onConfirm(draft.trim(), "manual"); setMode(null); setDraft(""); } };

  const editor = (placeholder: string, label: string) => (
    <div className="mt-2 flex items-center gap-3">
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setMode(null); }}
        placeholder={placeholder}
        aria-label={`${label} ${f.label}`}
        className="min-w-0 flex-1 border-b border-[color:var(--br-ink)]/30 bg-transparent py-1 text-[13.5px] outline-none transition-colors duration-200 focus:border-[color:var(--br-orange)]"
      />
      <button type="button" disabled={!draft.trim()} onClick={save} className={`${LINK} disabled:opacity-40`}>Save</button>
      <button type="button" onClick={() => setMode(null)} className={LINK}>Cancel</button>
    </div>
  );

  const flashClass = flashing ? `br-row-flash-${f.status}` : "";

  return (
    <motion.li
      id={`field-${f.id}`}
      layout="position"
      layoutId={`brief-row-${f.id}`}
      initial={staggerRows ? { opacity: 0, y: 8 } : { opacity: 0, y: 4 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: {
          duration: DUR.fast,
          delay: staggerRows ? staggerDelay(index) : 0,
          ease: EASE_SMOOTH,
        },
      }}
      exit={{ opacity: 0, y: -4, transition: { duration: DUR.quick, ease: EASE_SMOOTH } }}
      transition={{ layout: { duration: 0.32, ease: EASE_SMOOTH } }}
      className={`border-t border-[color:var(--br-line)] transition-colors duration-200 ${
        active ? "bg-[rgba(var(--br-ink-rgb),0.04)]" : "hover:bg-[rgba(var(--br-ink-rgb),0.025)]"
      } ${flashClass}`}
    >
      <button
        type="button"
        onClick={onActivate}
        aria-expanded={active}
        aria-label={`${f.label}: ${st.label}. ${active ? "Close" : "Open to edit"}`}
        className="flex w-full items-start gap-2.5 px-2 py-2.5 text-left active:bg-[rgba(var(--br-ink-rgb),0.03)]"
      >
        <span
          className="mt-[7px] h-2 w-2 shrink-0 rounded-full transition-colors duration-300"
          style={{ background: st.color }}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold leading-tight">{f.label}</span>
          <span className="mt-0.5 block text-[13.5px] leading-snug text-[color:var(--br-ink)]/75">
            {f.status === "confirmed" && f.value}
            {f.status === "unclear" && <>&ldquo;{f.quote}&rdquo; <span className="text-[color:var(--br-ink)]/50">fails {f.why?.join(" and ")}</span></>}
            {f.status === "tbc" && <span className="text-[color:var(--br-ink)]/50">[To be confirmed]</span>}
          </span>
        </span>
        <Chevron open={active} />
      </button>

      <AnimatePresence initial={false}>
        {active && (
          <motion.div
            key="details"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, transition: { duration: DUR.fast, ease: EASE_SMOOTH } }}
            exit={{ height: 0, opacity: 0, transition: { duration: 0.2, ease: EASE_SMOOTH } }}
            className="overflow-hidden"
          >
            <div className="px-2 pb-3 pl-[26px]">
              {f.status === "confirmed" ? (
                <>
                  <p className="text-[12.5px] leading-snug text-[color:var(--br-ink)]/60">
                    {f.source ? SRC[f.source] : ""}
                    {quotes.length > 0 && <> &middot; client said {quotes.map((q, i) => <span key={i}>{i > 0 ? " and " : ""}&ldquo;{q}&rdquo;</span>)}</>}
                  </p>
                  {mode === "edit" ? editor("New value", "Edit") : (
                    <div className="mt-2 flex gap-5">
                      <button type="button" onClick={() => open("edit")} className={LINK}>Edit</button>
                      <button type="button" onClick={onReopen} className={LINK}>Unconfirm (move back)</button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <p className="text-[12.5px] leading-snug text-[color:var(--br-ink)]/60">Ask: {f.ask}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {f.chips.map((c) => <Chip key={c} onClick={() => onConfirm(c, "call")}>{c}</Chip>)}
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.96 }}
                      transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
                      onClick={(e) => { e.stopPropagation(); open("custom"); }}
                      aria-pressed={mode === "custom"}
                      className={`rounded-full border border-dashed px-3 py-1 text-[12.5px] font-semibold transition-colors duration-150 ${mode === "custom" ? "border-[color:var(--br-orange)] text-[color:var(--br-orange)]" : "border-[color:var(--br-ink)]/40 hover:border-[color:var(--br-orange)]"}`}
                    >
                      Customize
                    </motion.button>
                  </div>
                  {mode === "custom" && editor("Type the specification", "Customize")}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

function Column({ title, color, list, props, headingDelay }: { title: string; color: string; list: Field[]; props: Props; headingDelay: number }) {
  return (
    <section aria-label={title}>
      <motion.h3
        initial={props.staggerRows ? { opacity: 0, y: 6 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.fast, delay: props.staggerRows ? headingDelay : 0, ease: EASE_SMOOTH }}
        className="mb-2 flex items-baseline gap-2"
      >
        <span className="br-display text-[22px] font-bold">{title}</span>
        <span className="text-[15px] font-semibold" style={{ color }}>
          <SubtleNumber value={list.length} />
        </span>
      </motion.h3>
      <ul className="border-b border-[color:var(--br-line)]">
        <AnimatePresence mode="popLayout" initial={false}>
          {list.length === 0 && (
            <motion.li
              key="empty"
              layout="position"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: DUR.fast, ease: EASE_SMOOTH } }}
              exit={{ opacity: 0, transition: { duration: DUR.quick } }}
              className="border-t border-[color:var(--br-line)] px-2 py-4 text-[13.5px] text-[color:var(--br-ink)]/50"
            >
              Nothing here yet.
            </motion.li>
          )}
          {list.map((f, index) => (
            <Row
              key={f.id}
              f={f}
              index={index}
              active={props.activeId === f.id}
              staggerRows={props.staggerRows}
              flashTick={props.flashIds?.[f.id]}
              onActivate={() => props.onActivate(f.id)}
              onConfirm={(v, s) => props.onConfirm(f.id, v, s)}
              onReopen={() => props.onReopen(f.id)}
            />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

export default function BriefPane(props: Props) {
  const all = props.session.fields;
  const confirmed = all.filter((f) => f.status === "confirmed").sort((a, b) => a.priority - b.priority);
  const open = all.filter((f) => f.status !== "confirmed").sort((a, b) => (a.status === b.status ? a.priority - b.priority : a.status === "unclear" ? -1 : 1));

  return (
    <div>
      <p className="mb-4 text-[13.5px] text-[color:var(--br-ink)]/60">
        <span style={{ color: ST.unclear.color }}>&bull;</span> unclear &nbsp;
        <span style={{ color: ST.tbc.color }}>&bull;</span> to be confirmed &nbsp;&middot;&nbsp; Open an item with the arrow to confirm, customize, edit or move it back.
      </p>
      <LayoutGroup>
        <div className="grid gap-x-8 gap-y-8 md:grid-cols-2">
          <Column title="Confirmed" color={ST.confirmed.color} list={confirmed} props={props} headingDelay={0.04} />
          <Column title="Unconfirmed" color={ST.unclear.color} list={open} props={props} headingDelay={0.08} />
        </div>
      </LayoutGroup>
    </div>
  );
}
