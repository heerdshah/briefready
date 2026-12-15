/** Export a brief: "Download PDF" opens the browser's print dialog on a clean one-page layout (choose "Save as PDF"), "Copy" puts the text on the clipboard. */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** briefMarkdown() only uses #, ##, "> ", "- " and "- [ ] ", so this tiny converter is enough. */
function mdToHtml(md: string): string {
  const out: string[] = [];
  let list = false;
  let quote: string[] = [];
  const closeList = () => { if (list) { out.push("</ul>"); list = false; } };
  const closeQuote = () => { if (quote.length) { out.push(`<blockquote>${quote.join("<br>")}</blockquote>`); quote = []; } };
  for (const raw of md.split("\n")) {
    const l = raw.trimEnd();
    if (l.startsWith("> ") || l === ">") { closeList(); quote.push(esc(l.replace(/^>\s?/, ""))); continue; }
    closeQuote();
    if (l.startsWith("## ")) { closeList(); out.push(`<h2>${esc(l.slice(3))}</h2>`); }
    else if (l.startsWith("# ")) { closeList(); out.push(`<h1>${esc(l.slice(2))}</h1>`); }
    else if (l.startsWith("- ")) {
      if (!list) { out.push("<ul>"); list = true; }
      const box = l.startsWith("- [ ] ");
      out.push(`<li>${box ? "&#9744; " : ""}${esc(box ? l.slice(6) : l.slice(2))}</li>`);
    } else if (l.trim()) { closeList(); out.push(`<p>${esc(l)}</p>`); }
    else closeList();
  }
  closeList();
  closeQuote();
  return out.join("\n");
}

const CSS = `
  @page { margin: 18mm; }
  body { font: 13px/1.55 "Plus Jakarta Sans", Inter, Arial, sans-serif; color: #141413; margin: 0; }
  h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: -0.02em; }
  h2 { font-size: 15px; margin: 22px 0 6px; padding-bottom: 4px; border-bottom: 1px solid #e4e0d8; }
  .meta { color: #6b6963; margin: 0 0 16px; font-size: 12px; }
  ul { margin: 0; padding-left: 18px; } li { margin: 3px 0; }
  blockquote { margin: 6px 0; padding: 8px 12px; border-left: 3px solid #f26430; background: #f5f3ee; white-space: pre-wrap; }
  p { margin: 4px 0; }
`;

export function downloadPdf(projectTitle: string, md: string): void {
  const [, ...rest] = md.split("\n"); // the markdown's own "# Project brief" heading is re-added below with the project name
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(projectTitle)} - brief</title><style>${CSS}</style></head><body>
    <h1>Project brief</h1>
    <p class="meta">${esc(projectTitle)} &middot; exported ${esc(new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }))} &middot; BriefReady</p>
    ${mdToHtml(rest.join("\n"))}
  </body></html>`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none";
  frame.srcdoc = html;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return;
    w.focus();
    w.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}
