# BriefReady (front-end prototype)

Zero-assumption project scoping. Clarify before you build.
React + TypeScript + Tailwind CSS v4 + Framer Motion, built with Vite.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build
```

Node 18+ required.

## Font

Drop `BootzyTM.woff2` (and optionally `BootzyTM.ttf`) into `public/fonts/`.
Until then the site falls back to Plus Jakarta Sans, then Inter.

## What you get

- **Navbar and footer** on every page (`Navbar.tsx`, `Footer.tsx`).
- **Hero**: the opening animation (`src/components/HeroAnimation.tsx`). It is deliberately not full screen, so the next
  section peeks in and a "Scroll to see how it works" cue appears when the intro ends. One "Skip Intro" (bottom centre) during the intro.
  "Explore BriefReady" or the arrow opens the workspace; anything pasted in the hero is analysed automatically.
- **Home page** below the hero: How it works (8 steps), then "Paste a message" with the Open workspace button.
- **Workspace** (`#/workspace`), split screen. The layout is the same before and after you analyze:
  - Left: the client message box (the text stays in the same box; highlights appear inside it, and clicking a
    highlighted phrase jumps to its item), then the **Follow-up from client** box right below it for pasting replies.
    "Show protected view" shows exactly what an AI service would receive.
  - Right: readiness score, feasibility / drift / conflict alerts, and four tabs:
    Brief (Confirmed and Unconfirmed side by side; the arrow on each row opens it. Unconfirmed items have chips and
    **Customize**; confirmed items have **Edit** and **Unconfirm**),
    Clarify (tick items to ask; every tick or untick scrolls to the message, which you can edit; tones are Casual and Formal),
    Scope tools (assumption firewall with the drafted client message shown right under it, what-if simulator),
    Deliver (who-provides-what, definition of done, export, gated build prompt).
  - Session is saved in the browser (localStorage). "New brief" clears it.

## How replies are understood

Every message goes through three layers, strongest guarantee first:

1. **Exact wording**: text in quotation marks that the client wants written on the site ("best store" on the home page) becomes
   **Specific wording: Home page: "best store"**. Quoted text is never read as an instruction (so the "store" in "best store" cannot
   become a new deliverable).
2. **Known fields**: pages, deadline (including "end of day"), budget, revisions, who provides copy / images / logo / domain / hosting,
   look and colour theme (likes and dislikes), features, hidden decisions.
3. **Catch-all**: any other explicit requirement ("keep the footer simple", "I don't want stock photos") is kept exactly as written
   under **Other requirements (as stated)**, so nothing the client says is silently dropped. Hedged wording ("maybe", "I don't mind") is not confirmed.

When the client changes an earlier answer (deadline was "by Friday", now "by end of day"), a compulsory yes / no pop-up asks whether to
update. Yes keeps the new value, No keeps the old one.

## Optional AI agent (recommended)

The rules above run in the browser with no setup. For wording the rules do not know, run the AI agent in `server/`:

```bash
cd server
ANTHROPIC_API_KEY=sk-ant-... node index.mjs        # http://localhost:8787   (Node 18+, no dependencies)
# in the project root:
cp .env.example .env                                # VITE_API_URL=http://localhost:8787
npm run dev
```

The agent reads each message and returns findings, **each with an exact quote**. The server rejects any finding whose quote is not
verbatim in the client's text and sends it back to the model to correct (up to 3 rounds); the browser checks again before using it.
Only masked text (phone, email and price tokens) ever leaves the browser, and the server refuses anything that still looks personal.
If the server is off or errors, the app silently keeps working on rules alone.
Set `ANTHROPIC_MODEL` to choose the model (default `claude-sonnet-5-5`).

`npm test` inside `server/` runs its self-test against a built-in mock model. `node dev/mock-anthropic.mjs` lets you try the pipeline without a key.

## Preferences: what the client wants and does NOT want

Look and feel, Colour theme and Features understand both likes and dislikes, in English and Hinglish
(`src/engine/prefs.ts`). "I don't want a Y2K look" confirms **Not Y2K**, "minimalistic look" adds **Minimalistic**
(shown together as "Minimalistic; not Y2K"), and "no dark theme, anything else works" confirms Colour theme **Not dark**.
Later replies merge with what is already known, and a contradiction ("actually dark is fine") is flagged instead of overwritten.
Uncertain wording ("maybe dark", "I don't mind dark") is never confirmed.

## What is real and what is mocked

| Piece | Status |
| --- | --- |
| PII redaction (phone, email, price) | Real, runs locally (`src/engine/redact.ts`) |
| Extraction, SMART + Hinglish audit, hidden-decision triggers, feasibility, reply reconciliation, drafts, prompt gating | Deterministic rule-based engine in `src/engine/`. It is a stand-in for the AI agents: same output shape, no LLM |
| `src/lib/api.ts` | The single seam. Calls the optional AI agent in `server/` when `VITE_API_URL` is set, otherwise rules only |

The engine's data model lives in `src/engine/types.ts`. Mirror it as Pydantic models on the backend.

## Design tokens

`src/globals.css`: cream `#F5F3EE`, ink `#141413`, orange `#F26430`, coral `#F69454`, violet `#9D7FEA`, line `#E4E0D8`.
Workspace status colours added on top of the palette: green `#4E8A5B` (confirmed), amber/coral (unclear), violet (to be confirmed).

## Notes

- The brief lists Next.js. This prototype uses Vite for a zero-config start. All components are plain React,
  so moving to Next.js is a copy: add `"use client"` to the components and replace the hash routing in `App.tsx` with pages.
- Zero emojis anywhere in the UI.
