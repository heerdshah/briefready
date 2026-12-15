# BriefReady: backend to build

**Status:** a first version of the AI agent layer now exists in `server/` (Node, zero dependencies): `POST /api/interpret` with a
forced tool call, exact-quote verification, a verify-and-retry agent loop, PII refusal, CORS and size limits. It has been tested against a
mock model; it has not been run against a live API key yet. Items below that it covers are marked DONE (prototype). Everything else is still to build.

The UI already works end to end against a local mock engine. Everything below replaces `src/lib/api.ts` and the
rule-based engine in `src/engine/` with the real service. Suggested stack from the brief: Python, FastAPI, Pydantic, a structured-output LLM API.

## 1. Must-have for Round 2 (core MVP)

1. **FastAPI service skeleton**: `/health`, CORS for the front-end origin, env-based config, structured error codes, request timeouts.
2. **Pydantic schemas** mirroring `src/engine/types.ts`: `Span`, `Field`, `Alert`, `Suggestion`, `Session`, `ReplyReport`.
   Use `extra="forbid"`, enums for `status` (`confirmed | unclear | tbc`) and `source`, so hallucinated fields are rejected.
3. **`POST /api/analyze`** (PARTLY DONE: `server/index.mjs` `/api/interpret` covers extraction for first messages and replies): input is the already-redacted message. Runs the pipeline and returns a `Session`.
   - **Extractor agent**: literal deliverables, dates, constraints only, each with an exact quote.
   - **SMART + Hinglish auditor**: classifies vague phrases, returns which SMART criterion fails, the clarifying question (formal + casual) and chips.
   - **Hidden-decision expander**: keyword to sub-decisions (store to payment, shipping, inventory).
   - **Feasibility auditor**: timeline vs scope collision with options, no invented costs.
   - **Assumption firewall**: industry suggestions returned in `suggestions`, never in `fields`.
4. **Quote verification layer (the zero-hallucination guarantee)** (DONE in `server/index.mjs`, mirrored in `src/engine/ai.ts`): after the LLM answers, reject or re-prompt any item whose `quote`
   is not a verbatim substring of the input. Compute spans on the server. Note: the front-end highlights the ORIGINAL text, while the
   server only sees the REDACTED text. Return quotes plus redacted-text offsets, and have the client re-locate them in the original
   (token aware). Today `src/engine/analyze.ts` does this locally.
4b. **Preference extraction (likes AND dislikes)**: for look, colour theme and features, return `likes[]` and `avoids[]` with the
   exact quote for each ("I don't want Y2K" is a confirmed exclusion, not a missing answer). Replies must MERGE into existing
   likes/avoids and raise a conflict when a new like contradicts an earlier avoid. Never confirm hedged wording ("maybe", "not sure", "I don't mind").
   The reference implementation is `src/engine/prefs.ts` and the merge in `src/engine/reconcile.ts`.
5. **Hinglish lexicon + SMART rubric as data** (versioned JSON): move the lists from `src/engine/lexicon.ts` so non-engineers can extend them.
6. **Golden test set**: 30+ English and Hinglish messages with expected confirmed / unclear / tbc outputs; CI fails if any confirmed
   item lacks a verbatim quote.

## 2. Must-have for Round 3 (advanced reasoning and demo)

7. **`POST /api/reconcile`**: input is the existing session plus the redacted reply. Promotes answered fields, flags conflicts and
   scope drift (the rules in `src/engine/reconcile.ts`, e.g. "under 4 pages" then "7 pages"), adds newly triggered decisions.
8. **`POST /api/compose`** (optional LLM polish): formal email and casual WhatsApp drafts, restricted to the selected unconfirmed items.
   The deterministic templates in `src/engine/compose.ts` are the fallback.
9. **Build-prompt generator + gate rules** (server-side enforcement): only confirmed facts, `[TO BE CONFIRMED]` placeholders,
   "do not assume" rules. Optional, since the UI builds it locally today.
10. **Feasibility knowledge base**: complexity patterns ("like Uber", "game", "3D") and sensible reduce-scope options. Never output prices or invented timelines.

## 3. Privacy and safety

11. **Second-pass PII check**: reject any payload that still contains a phone number, email or price. Never log raw request bodies.
12. **No persistence by default**: process in memory, return, forget. Document the retention policy.
13. **LLM provider abstraction** with retries, JSON-mode / function-calling, temperature 0, and a hard cap on input size.
14. **Rate limiting and API-key handling** (keys only on the server, never in the browser).

## 4. Later (future scope in the brief)

15. Auth and database (Postgres) for a multi-project client dashboard, brief versions and pending replies.
16. Proposal / quotation builder, SOW and contract drafting from confirmed briefs.
17. Mid-project scope drift monitor against a locked baseline brief.
18. Shareable read-only client sign-off link.

## 5. Ops

19. pytest suite, GitHub Actions CI, Dockerfile, deploy (Render / Railway / Fly), basic observability (latency, validation-rejection rate).

## Front-end swap points

- `src/lib/api.ts`: `analyzeBrief(text)` becomes `POST /api/analyze`, `reconcileReply(session, reply)` becomes `POST /api/reconcile`.
- Always send `redact(text).text`, never the original.
- Keep the response shape equal to `Session` and the UI needs no other changes.
