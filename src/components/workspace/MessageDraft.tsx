import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { buildEmail, buildWhatsApp, openFields } from "../../engine/compose";
import type { Session } from "../../engine/types";
import { DUR, EASE_SMOOTH } from "../../lib/motion";
import { CopyBtn, Tabs } from "./ui";

export type Channel = "casual" | "formal";

/**
 * Which open items go into the message, which tone is shown, and the (editable) message text.
 * Shared by the Clarify and Scope tools tabs. Edits are kept until the selection or the proposals
 * change, at which point the message is regenerated so it always matches the ticked items.
 */
export function useDraft(session: Session | null) {
  const open = useMemo(() => (session ? openFields(session) : []), [session]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [channel, setChannel] = useState<Channel>("casual");
  // Scope tools: the message only appears once something has been proposed, and then stays (even after a withdraw)
  const [showProposal, setShowProposal] = useState(false);
  const hasSession = session !== null;
  useEffect(() => { if (!hasSession) setShowProposal(false); }, [hasSession]);
  const [edits, setEdits] = useState<{ sig: string; casual?: string; formal?: string }>({ sig: "" });

  const ids = open.filter((f, i) => picked[f.id] ?? i < 6).map((f) => f.id);
  const sig = `${ids.join(",")}|${session ? session.suggestions.filter((s) => s.state === "proposed").map((s) => s.id).join(",") : ""}`;

  const generated = useMemo(() => {
    if (!session) return { casual: "", formal: "" };
    const e = buildEmail(session, ids);
    return { casual: buildWhatsApp(session, ids), formal: `Subject: ${e.subject}\n\n${e.body}` };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, sig]);

  const live = edits.sig === sig ? edits : { sig };
  const text = live[channel] ?? generated[channel];
  const edited = live[channel] !== undefined;
  const setText = (v: string) => setEdits({ ...live, sig, [channel]: v });
  const reset = () => setEdits({ ...live, sig, [channel]: undefined });

  return { open, picked, setPicked, ids, channel, setChannel, text, edited, setText, reset, showProposal, setShowProposal };
}
export type Draft = ReturnType<typeof useDraft>;

export default function MessageDraft({ draft }: { draft: Draft }) {
  return (
    <div>
      <Tabs tabs={[{ id: "casual" as const, label: "Casual" }, { id: "formal" as const, label: "Formal" }]} value={draft.channel} onChange={draft.setChannel} />
      <AnimatePresence mode="wait">
        <motion.div
          key={draft.channel}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -2 }}
          transition={{ duration: DUR.quick, ease: EASE_SMOOTH }}
          className="mt-4"
        >
          <textarea
            value={draft.text}
            onChange={(e) => draft.setText(e.target.value)}
            rows={Math.min(22, Math.max(6, draft.text.split("\n").length + 1))}
            aria-label={`${draft.channel === "casual" ? "Casual" : "Formal"} message, editable`}
            className="w-full resize-y rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-4 text-[14.5px] leading-relaxed outline-none transition-[border-color,box-shadow] duration-200 focus:border-[color:var(--br-orange)] focus:shadow-[0_0_0_3px_rgba(242,100,48,0.1)]"
          />
          <p className="mt-1.5 text-[12.5px] text-[color:var(--br-ink)]/55">You can edit this message. Ticking or unticking an item rewrites it.</p>
          <div className="mt-2 flex gap-6">
            <CopyBtn text={draft.text} label="Copy message" />
            {draft.edited && (
              <button type="button" onClick={draft.reset} className="text-[13px] font-semibold underline decoration-[color:var(--br-line)] decoration-2 underline-offset-4 transition-colors duration-200 hover:decoration-[color:var(--br-orange)]">
                Reset to generated
              </button>
            )}
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
