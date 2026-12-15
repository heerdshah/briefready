/** Shared footer, shown on every page. */
export default function Footer() {
  return (
    <footer className="mt-auto hidden border-t sm:block border-[color:var(--br-line)]">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-x-8 gap-y-2 px-5 py-7 text-[13px] text-[color:var(--br-ink)]/60 sm:px-8">
        <p>
          <span className="br-display text-[18px] font-bold text-[color:var(--br-ink)]">BriefReady</span>
          <span className="ml-3">Zero-assumption project scoping. Clarify before you build<span className="text-[color:var(--br-orange)]">.</span></span>
        </p>
        <p>Messages are masked on your device before analysis.</p>
      </div>
    </footer>
  );
}
