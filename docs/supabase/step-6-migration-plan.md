# BriefReady – Step 6: Supabase PostgreSQL Migration & Implementation Plan

> **Status:** Preparation document only (Synchronized with [step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql) Revision 9 — Final Review Corrections). No SQL has been executed, no Supabase tables/policies exist yet, and no frontend source files have been changed for Step 6.

### Change Summary (Synchronized with SQL Revision 9 Final Review Corrections)
1. **Completed Section `1F` constraint preflight:** Added constraint inspection (`pg_constraint` on `public.profiles` and `public.briefs`) reporting table name, constraint name, type, full definition, validation status (`convalidated`), deferrability (`condeferrable`), and initially deferred status (`condeferred`), requiring comparison against the saved snapshot before modifying any object.
2. **Strengthened Section `8E` privilege verification (`8E.1`–`8E.3`):** Replaced display-only privilege queries with explicit `FULL OUTER JOIN` `PASS`/`FAIL` checks across `PUBLIC`, `anon`, and `authenticated` for table-level grants (`8E.1`), `profiles` column-level grants (`8E.2`), and exact function identity signatures via `aclexplode` (`8E.3`, never combining overloads and excluding the function owner's inherent `EXECUTE` privilege).
3. **Validated Section `8F` (`8F.2` & `8F.3`):** Tightened `8F.3` constraint definitions to anchored PostgreSQL `pg_get_constraintdef` AST output patterns, added `convalidated` (`is_validated`) verification, and supported `extensions.`/`public.` `gen_random_uuid()` resolution in `8F.2`.
4. **Strengthened clean-state, rerun & transaction rules:** Explicitly documented that `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `DROP TRIGGER IF EXISTS`, `DROP POLICY IF EXISTS`, and `CREATE OR REPLACE FUNCTION` do not establish ownership or structural compatibility, required stopping if pre-existing objects cannot be positively confirmed as BriefReady-owned and Revision-9-compatible, and required single-transaction (`BEGIN; ... COMMIT;`) execution for Sections 2–7 with an explicit fallback procedure if transactions cannot be used.

### Earlier Revision Summaries (Preserved)
- **Synchronized with SQL Revision 9 (Rev. 11):** Updated Phase A (`1D`–`1F`) and Phase C (`8A`–`8F`), including `profiles_username_lower_uidx` standalone index distinction, anchored `8D` policy check, and `8F` table/column/constraint verification.
- **Index-ownership inspection & rollback safeguards (Rev. 10):** Added `pg_constraint.conindid` checks to Step A Query 4 and forbade dropping constraint-backed indexes with `DROP INDEX`.
- **Complete Step A ownership-inspection queries (Rev. 9):** Added read-only `pg_catalog` queries covering `profiles`/`briefs` relations, columns, constraints, indexes, triggers, functions, and RLS policies, plus strict evidence comparison rules.
- **Rollback ownership enforcement & cloud-data loss safeguards (Rev. 8):** Removed unconditional `DROP ... IF EXISTS`, required verified cloud backups or explicit loss acceptance, kept Supabase Auth signups disabled through rollback + `remaining_briefready_signup_triggers = 0` check, and enforced no-`CASCADE` transactional drops.
- **Diagnostics, object ownership preflight & rollback recovery (Rev. 7):** Classified `ON CONFLICT DO NOTHING` inserts strictly from upsert return values, tracked concurrent cloud conflicts separately, required pre-deployment catalog inspection for all named BriefReady objects, and required verifying `briefready_on_auth_user_created` absence before re-enabling signups.

### Earlier Revision Summaries (Preserved)
1. **Non-cascading BriefReady-only rollback SQL:** Removed `DROP TABLE ... CASCADE` in Section 5; added explicit dependency-ordered drops for BriefReady triggers, policies, functions, constraints, indexes, and tables inside a transaction so unexpected dependencies abort safely for manual `pg_depend` inspection while preserving unrelated Supabase Auth objects, triggers, functions, and extensions.
2. **Duplicate local ID precedence clarified:** Explicitly documented that active `history` supersedes `trash` if an ID appears in both, `current.session` supersedes `history.session` when `current.id` is in active `history` (preserving `history` metadata and `times`), and a `current.id` found *only* in `trash` is never undeleted or assigned as `current_brief_id`.
3. **Cloud conflict diagnostics:** Documented pre/post-upsert diagnostic tracking distinguishing newly inserted records, pre-existing matching records, and pre-existing cloud records differing from local candidates—without altering `ON CONFLICT (user_id, local_id) DO NOTHING` or overwriting cloud records—and clarified that completion-marker verification proves cloud presence for all expected IDs, not that local data replaced cloud data.
4. **Synchronized with SQL Revision 8 & Section 8D:** Documented Section 4's function + `tgtype = 5` trigger guard, Section 8B's `LEFT JOIN` PASS/FAIL trigger check, Section 8C's `pg_get_indexdef` check, Section 8D's `FULL OUTER JOIN` policy-definition check, Section 8E's table/column/RPC privilege verification, and accurately distinguished table-level `SELECT` vs column-level `UPDATE (current_brief_id)` on `public.profiles`.
5. **Frontend cutover username requirement:** Explicitly required `supabase.rpc("change_my_username", { new_username: newUsername })` as the sole post-migration username-change path and banned keeping `supabase.auth.updateUser({ data: { username } })` as an alternative.

### Earlier Revision Summaries (Preserved)
- **Auth gate & privilege revocations (Rev. 5):** Required disabling new signups at the Supabase Auth project configuration level throughout Sections 2–7 until Section 8 verification passes; revoked `ALL` from `public, anon, authenticated` on `profiles`, `briefs`, `is_username_available(text)`, and `change_my_username(text)` before explicit grants.
- **Trigger naming, `1D` check & race fix (Rev. 4):** Named signup trigger/function `briefready_on_auth_user_created` / `public.briefready_handle_new_user()`, added read-only Query `1D` for `auth.users` triggers, and documented why trigger-before-backfill alone cannot detect unbackfilled `auth.users`.
- **Deployment ordering & data rules (Rev. 2–3):** Ordered Sections 2–7 cleanly, preserved `message_times` with `'{}'::jsonb` fallback, reserved `demo_freelancer` / `demo_studio` server-side, enforced `current_brief_id` isolation, and kept `localStorage` untouched as a backup.

---

## 1. Architecture Summary

| Concern | Decision |
|---|---|
| **Profiles** | `public.profiles` (`1:1` with `auth.users.id`), canonical `username`, `current_brief_id` pointer, global case-insensitive uniqueness (`lower(username)`), reserved demo names rejected. |
| **Briefs, History & Trash** | Unified `public.briefs` table using soft deletion (`deleted_at timestamptz null`), full `Session` stored as `jsonb`, `message_times` as `jsonb`, and `local_id` for idempotent migration. |
| **Database Access** | Direct `@supabase/supabase-js` client from React protected by PostgreSQL Row Level Security (`auth.uid()`). No FastAPI proxy for ordinary brief CRUD. |
| **Privacy** | Complete `Session` (including `messages` and `masked` PII mappings) stored inside `briefs.session` protected strictly by RLS. Never log `session` contents or PII. |
| **Local Data Safety** | `localStorage` remains completely untouched as a local backup after migration; demo accounts (`demo_freelancer`, `demo_studio`) and expired trash are never migrated. |
| **Username Uniqueness & Frontend Cutover** | Server-side `profiles_username_not_reserved` CHECK, `profiles_username_lower_uidx` unique index, `briefready_on_auth_user_created` signup trigger, `is_username_available` check, and atomic `change_my_username` RPC (sole username-change path after cutover). |

---

## 2. Manual Preflight & SQL Execution Sequence

All SQL lives in [step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql).

### Phase A — Manual Preflight Inspection (Run First, Read-Only)
Run **Queries `1A`–`1F`** from Section 1 of [step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql) in the Supabase SQL Editor and **save the outputs of `1D`–`1F` as your pre-deployment snapshot**:
1. **Query 1A:** Inspect every existing `auth.users` row, its `raw_user_meta_data->>'username'`, and its validation classification (`OK`, `MISSING`, `INVALID_FORMAT`, `RESERVED_DEMO`).
2. **Query 1B:** Detect case-insensitive duplicate usernames across `auth.users`.
3. **Query 1C:** List rows with missing, invalid (`^[A-Za-z0-9_.]{3,20}$`), or reserved demo (`demo_freelancer`, `demo_studio`) usernames.
4. **Query 1D:** Inspect **all** existing non-internal triggers (plus target function signature, `tgtype`, and `tgenabled`) on `auth.users`, `public.profiles`, and `public.briefs`. **Do NOT drop, replace, or modify any unrelated triggers or functions**. If any BriefReady-named trigger already appears before initial deployment, **stop deployment** until its trigger definition and target function are inspected and positively confirmed as BriefReady-owned.
5. **Query 1E:** Inspect **all** existing functions in `public` matching any BriefReady function name across **any** argument signature (`pg_get_function_identity_arguments`, owner, `security_definer`, `proconfig`, and full body) before Sections 4, 6B, or 7 run `CREATE OR REPLACE FUNCTION`. If any existing signature cannot be positively identified as BriefReady-owned, **stop rather than replace it**.
6. **Query 1F:** Inspect existing `public.profiles` / `public.briefs` relations, **all existing constraints** (`pg_constraint`: table name, constraint name, constraint type, full definition, `convalidated` validation status, `condeferrable`, `condeferred`), indexes (with `pg_constraint.conindid` showing whether each index is standalone vs constraint-backed), and RLS policies that Sections 2–6 may create, replace, or drop.
   - Covered BriefReady objects: tables (`public.profiles`, `public.briefs`), constraints (`profiles_pkey`, `profiles_id_fkey`, `profiles_current_brief_fk`, `profiles_username_format`, `profiles_username_not_reserved`, `briefs_pkey`, `briefs_user_id_fkey`, `briefs_title_length`, `briefs_session_is_object`, `briefs_message_times_is_object`, `briefs_local_id_nonempty`), 7 standalone indexes (`profiles_username_lower_uidx`, `briefs_user_local_id_uidx`, `briefs_active_user_updated_idx`, `briefs_active_user_created_idx`, `briefs_active_user_starred_idx`, `briefs_trash_user_deleted_idx`, `briefs_title_trgm_idx`), 4 triggers (`briefready_on_auth_user_created`, `trg_profiles_updated_at`, `trg_briefs_before_update`, `trg_briefs_clear_current_on_delete`), 6 functions (`briefready_handle_new_user()`, `set_profile_updated_at()`, `handle_brief_before_update()`, `clear_current_brief_on_soft_delete()`, `is_username_available(text)`, `change_my_username(text)`), and 6 RLS policies.
   - **Why `IF NOT EXISTS`, `DROP ... IF EXISTS`, and `CREATE OR REPLACE FUNCTION` are NOT ownership checks:** `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` silently skip creation if another object already shares that name—even with incompatible columns, constraints, or ownership. Similarly, `DROP TRIGGER IF EXISTS`, `DROP POLICY IF EXISTS`, and `CREATE OR REPLACE FUNCTION` overwrite or remove objects blindly by name/signature without proving BriefReady ownership.
   - **Clean-state vs. rerun stop rule:** Save `1D`–`1F` as your pre-deployment snapshot and compare before running Sections 2–7. For a fresh deployment, `1D`–`1F` must show no pre-existing BriefReady-named objects. For a rerun, **every** existing named object must be positively identified as BriefReady-owned and structurally compatible with this exact Revision 9 migration; otherwise, **deployment MUST stop** rather than replacing or dropping any object.

If **1B** or **1C** returns any rows, or if **1D**–**1F** detect any unverified or incompatible pre-existing object, resolve/confirm them manually (confirming with account owners—never auto-renaming or overwriting unrelated objects) before proceeding.

### Phase B — Mandatory Signup Pause & Deployment Sections (Sections 2–7)

**Why Disabling New Registrations in Supabase Auth Is Mandatory (Signup-Race Explanation):**
- `profiles_username_lower_uidx` enforces uniqueness only across rows already present in `public.profiles`; it **cannot** detect usernames belonging to existing `auth.users` rows that have not yet been backfilled.
- Creating `briefready_on_auth_user_created` before the backfill **alone does not** prevent a username collision: if signups remain enabled in Supabase Auth before Section 5 completes, a new signup could claim an existing unbackfilled user's username first, causing the Section 5 backfill to fail.
- **Disabling only the React registration UI is NOT sufficient**, because direct requests to Supabase Auth bypass the frontend UI, and an informal quiet maintenance window is not sufficient either.
- Therefore, **disabling new user signups at the Supabase Auth project configuration level** (the Auth setting controlling whether new users can sign up) is **mandatory throughout Sections 2–7 and until Section 8 verification succeeds** (unless a separately verified database-locking strategy guarantees safety).

**Mandatory Deployment Sequence & Transaction Rules:**
1. Confirm **Phase A (Queries `1A`–`1F`)** is complete, the pre-deployment snapshot (`1D`–`1F`) is saved, `1B`/`1C` return `0` rows, and every pre-existing matching object in `1D`–`1F` (if any) has been positively identified as BriefReady-owned and compatible with Revision 9 (stopping if uncertain).
2. **Disable new user signups in the Supabase Auth project configuration** (not only in the React UI) for the **entire deployment**.
3. Execute **Deployment Sections 2–7** in exact order **inside a single transaction (`BEGIN; ... COMMIT;`)** wherever supported by the Supabase SQL execution environment (so any error rolls back all DDL and backfill atomically):
   - **If single-transaction execution is not supported by the environment (or an autocommit runner stops mid-script):** Stop immediately on the first failed statement, **keep Supabase Auth signups disabled**, re-run `1D`–`1F` and Step A catalog inspection against your pre-deployment snapshot to determine which sections applied, and either resolve/complete the remaining sections manually or run a reviewed Step B rollback + Step C verification before ever re-enabling signups.
   1. **Section 2 — Extensions & Tables (Deployment Order 1 of 6):** Enables `pgcrypto` and `pg_trgm`; creates `public.profiles` (including `profiles_username_format` and `profiles_username_not_reserved`), unified `public.briefs`, and `profiles_current_brief_fk` (`ON DELETE SET NULL`).
   2. **Section 3 — Unique Username Index (Deployment Order 2 of 6):** Creates `profiles_username_lower_uidx` (`UNIQUE (lower(username))`) before installing the signup trigger or backfill.
   3. **Section 4 — Signup Trigger (Deployment Order 3 of 6):** Runs a pre-drop guard checking `pg_trigger` + `pg_proc`: if `briefready_on_auth_user_created` already exists on `auth.users`, deployment **aborts** unless it targets `public.briefready_handle_new_user` **and** is configured as row-level `AFTER INSERT` (`tgtype = 5`), preserving safe idempotent reruns only for a confirmed BriefReady trigger (operators must still verify via `1D`–`1E`). Then creates `public.briefready_handle_new_user()` (`SECURITY DEFINER`, `search_path = public, pg_temp`, `REVOKE ALL FROM public, anon, authenticated`) and installs `briefready_on_auth_user_created`, rejecting invalid or reserved demo usernames (`demo_freelancer`, `demo_studio`) and reserving the canonical `public.profiles` row on `signUp()`.
   4. **Section 5 — Safe Backfill for Existing Auth Users (Deployment Order 4 of 6):** Re-verifies no missing, invalid, reserved demo, or duplicate usernames remain (aborting cleanly via `RAISE EXCEPTION` if any exist), then backfills `public.profiles` from `auth.users` using `ON CONFLICT (id) DO NOTHING`.
   5. **Section 6 — Remaining Indexes, Triggers, Grants & RLS Policies (Deployment Order 5 of 6):**
      - **6A (Remaining `briefs` Indexes):** Creates `briefs_user_local_id_uidx` (`UNIQUE (user_id, local_id)`), active/starred/trash partial indexes, and `briefs_title_trgm_idx`.
      - **6B (Remaining Triggers):** Installs `set_profile_updated_at()`, `handle_brief_before_update()` (enforcing immutable `id`, `user_id`, `local_id`, and `created_at` with SQLSTATE `42501`, and updating `updated_at` only on `session` changes), and `clear_current_brief_on_soft_delete()` (clearing `profiles.current_brief_id` on soft delete while leaving it untouched on restore), all pinning `search_path = public, pg_temp` and explicitly revoking `EXECUTE` from `public, anon, authenticated`.
      - **6C (Privileges & RLS):** Runs `REVOKE ALL ON public.profiles FROM public, anon, authenticated` and `REVOKE ALL ON public.briefs FROM public, anon, authenticated`, then grants `authenticated` **table-level `SELECT`** and **column-level `UPDATE (current_brief_id)`** on `public.profiles` and **table-level `SELECT, INSERT, UPDATE, DELETE`** on `public.briefs`, enables RLS on both tables, and creates all 6 non-recursive `auth.uid()` policies.
   6. **Section 7 — RPCs (Deployment Order 6 of 6):** Creates `is_username_available(candidate)` and `change_my_username(new_username)` (both revoking all privileges `FROM public, anon, authenticated` before granting `EXECUTE` to `anon, authenticated` for `is_username_available` and only `authenticated` for `change_my_username`), both rejecting `demo_freelancer` and `demo_studio` server-side, with `change_my_username` updating `public.profiles` and `auth.users.raw_user_meta_data` in one transaction.
4. Run **Phase C (Section 8 Verification)** and confirm every check reports `PASS`.
5. **Re-enable new user signups in the Supabase Auth project configuration** only **after** Section 8 verification succeeds.

### Phase C — Post-Deployment Verification & Deferred Cleanup
Run **Section 8 (`8A`–`8F`, read-only, zero PII)** immediately after Sections 2–7 complete while Supabase Auth signups remain disabled:
- **Section 8A:** Verifies `auth_users_without_profile = 0` (aggregate count only).
- **Section 8B (`8B.1` & `8B.2`):** Uses `expected` CTEs + `LEFT JOIN` against `pg_trigger` / `pg_proc` to verify both the signup trigger on `auth.users` (`briefready_on_auth_user_created`, `tgtype = 5`) and all 3 BriefReady table triggers (`trg_profiles_updated_at`, `trg_briefs_before_update`, `trg_briefs_clear_current_on_delete` including `UPDATE OF deleted_at`), reporting `FAIL (...)` for missing, wrong-function, wrong-event/timing/level, or non-normal-enabled triggers (`tgenabled` not in `'O'`, `'A'`) and explaining `tgenabled` modes (`O`, `A`, `R`, `D`).
- **Section 8C (`8C.1` & `8C.2`):** Verifies `profiles_username_lower_uidx` (`8C.1`) and all **7 expected standalone BriefReady indexes** (`8C.2`)—checking existence, `indisunique`, `indisvalid`, `indisready`, `pg_get_indexdef(i.oid)`, and `is_constraint_backed = false` (confirming `profiles_username_lower_uidx` and the 6 `briefs` indexes are standalone indexes, not constraint-backed).
- **Section 8D:** Verifies `rowsecurity = true` on `profiles` and `briefs`, confirms `total_policies = 6` and `expected_policies_present = 6`, and runs a `FULL OUTER JOIN` against `pg_policies` checking each policy's table, name, `cmd`, `roles` (`{authenticated}`), `PERMISSIVE` setting, `USING` (`qual`), and `WITH CHECK` (`with_check`). For `profiles_update_current_brief_own`, validates the complete `WITH CHECK` boolean structure via an anchored full-expression pattern (`^...$`) so extra weakening `OR` clauses or unexpected predicates cannot report `PASS`.
- **Section 8E (`8E.1`–`8E.3`):** Runs explicit `FULL OUTER JOIN` `PASS`/`FAIL` verification across `PUBLIC`, `anon`, and `authenticated` for table-level privileges (`8E.1`: `profiles` `SELECT`, `briefs` CRUD, 0 `PUBLIC`/`anon` grants), `profiles` column-level privileges (`8E.2`: `SELECT` on all 5 columns and `UPDATE` strictly on `current_brief_id` for `authenticated`), and exact function identity-signature `EXECUTE` grants via `aclexplode` (`8E.3`: no `PUBLIC`/`anon`/`authenticated` grants on the 4 trigger functions, `authenticated` only on `change_my_username(text)`, `anon` and `authenticated` on `is_username_available(text)`—never combining overloads and never treating the function owner's inherent `EXECUTE` privilege as an unexpected client grant).
- **Section 8F (`8F.1`–`8F.3`):** Verifies complete schema structure: `profiles` and `briefs` exist as ordinary tables with RLS enabled (`8F.1`), all 17 expected columns match exact `format_type`, `attnotnull`, and `pg_get_expr` defaults (`8F.2`), and all 11 expected constraints match expected types, `convalidated = true`, and anchored `pg_get_constraintdef` definitions (`8F.3`), flagging missing or unexpected columns/constraints as `FAIL`.
- **Section 9 — Deferred 30-Day Trash Retention:** Documents `deleted_at <= now() - interval '30 days'`. **Do not execute or schedule yet.**

---

## 3. How Current Brief, History & Trash Will Be Migrated

In the existing app ([src/lib/storage.ts](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/src/lib/storage.ts) and [src/components/workspace/Workspace.tsx](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/src/components/workspace/Workspace.tsx)):
- `briefready:current:v2:<username>` stores `{ id: string; session: Session } | null`.
- `briefready:history:v2:<username>` stores `HistoryItem[]`.
- `briefready:trash:v2:<username>` stores `TrashItem[]` (`deletedAt > Date.now() - 30 * 86_400_000`).

### Migration Algorithm (Implemented in Later Frontend Step)

1. **Eligibility & Reserved Demo Isolation:**
   - Run **only** when `authSource === "supabase"` and the normalized username is not `"demo_freelancer"` or `"demo_studio"`.
   - Because PostgreSQL enforces reserved demo usernames server-side on signup and username change (`briefready_handle_new_user`, `change_my_username`), real Supabase accounts can never own `demo_freelancer` or `demo_studio`, removing any need for unreliable demo-payload heuristics.
   - Demo sessions (`DEMOS` in [src/lib/demo.ts](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/src/lib/demo.ts)) remain strictly in `localStorage` and are never migrated.
   - Skip early if completion marker `briefready:migrated:v1:<auth_uid>:<username_lower>` is already `"1"` (while keeping the migration idempotent even if re-run without the marker).

2. **In-Memory Deduplication by `local_id` & Duplicate ID Precedence Rules:**
   Build a single `Map<string, CandidateBrief>` keyed by `local_id` so every brief maps to at most **one** candidate row, applying deterministic precedence if the same `id` appears across multiple local stores:
   - **Step 2a — Trash (`deleted_at IS NOT NULL`):** Read `briefready:trash:v2:<username>`, filter strictly to non-expired items (`item.deletedAt > Date.now() - 30 * 86_400_000`; expired trash is never migrated), and record by `local_id = item.id` with `deleted_at = new Date(item.deletedAt).toISOString()`, preserving `title`, `createdAt`, `updatedAt`, `done`, `starred`, `renamed`, `session`, and `times`.
   - **Step 2b — History (`deleted_at IS NULL`):** Read `briefready:history:v2:<username>` and record by `local_id = item.id` with `deleted_at = null`, preserving `title`, `createdAt`, `updatedAt`, `done`, `starred`, `renamed`, `session`, and `times`. **Active `history` strictly takes precedence over `trash`**: if the same `local_id` appears in both `history` and `trash`, the active `history` record overwrites the `trash` candidate in the map.
   - **Step 2c — Current Brief (`loadCurrent`):** Read `briefready:current:v2:<username>` (`{ id, session } | null`). Ignore if `!current?.id || !current.session?.messages?.length`.
     - **If `current.id` exists in active `history`:** Do **not** create another database row. Keep the single active entry in the map, replace its `session` with `current.session` (so unsaved/latest active workspace edits take precedence over a stale `history.session`), preserve the existing `history` metadata and timestamps (`title`, `createdAt`, `updatedAt`, `done`, `starred`, `renamed`, and existing `times`), and record `current.id` as the candidate for `profiles.current_brief_id`.
     - **If `current.id` is found ONLY in `trash` (not in active `history`):** Never undelete it, never promote it to active history, and never assign it as `profiles.current_brief_id`.
     - **If `current.id` is NOT in `history` or `trash` (unsaved active brief):** Insert one active candidate record with `local_id = current.id`, `session = current.session`, `title = titleOf(current.session)`, `done = false`, `starred = false`, `renamed = false`, `deleted_at = null`, `message_times = {}`, and cloud-import `created_at`/`updated_at`, and record `current.id` as the candidate for `profiles.current_brief_id`.

3. **Message Timestamp Migration & Fallback:**
   - Retain **only** timestamps from `item.times` (`Record<Msg.id, number>`) whose key corresponds to a message ID present in the **final migrated `session.messages`** (whether the record came from `HistoryItem`, `TrashItem`, or `current.session` superseding `history.session`). Any stale keys in `item.times` not present in the final `session.messages` are dropped so `message_times` stays aligned with the migrated session.
   - Any message ID present in the final `session.messages` that has no entry in `item.times` (including new messages in `current.session` not yet recorded in `history.times`, or an unsaved `current` brief / legacy item without `times`) remains **omitted** from `message_times`.
   - **Never stamp migration time (`Date.now()`) as an original message creation time** or fabricate missing timestamps.
   - **Fallback when no matching timestamps exist (e.g., an unsaved `current` brief or legacy item without `times`):** Store `message_times = '{}'::jsonb` (the schema default). When `message_times[msg.id]` is absent, the UI must treat the timestamp as unrecorded/omitted rather than displaying migration time as the client's original send time.

4. **Idempotent Cloud Upsert & Cloud Conflict Diagnostics:**
   - Execute the upsert into `public.briefs` with `user_id = auth.uid()` and `onConflict: "user_id,local_id"`, **`ignoreDuplicates: true`** (`ON CONFLICT DO NOTHING`) returning **only** the actually inserted rows (`.select("id, local_id")`):
     1. **Pre-upsert read:** Query existing cloud rows for `(user_id = auth.uid(), local_id IN candidateLocalIds)` selecting **every** field used in conflict comparison (`id`, `local_id`, `session`, `title`, `done`, `starred`, `renamed`, `deleted_at`, `message_times`) plus `created_at` and `updated_at` for diagnostic context.
     2. **Upsert (`ON CONFLICT DO NOTHING` + `RETURNING`):** Track `insertedLocalIds` strictly from the rows explicitly returned by the upsert call itself.
     3. **Post-upsert read:** Query `(user_id = auth.uid(), local_id IN candidateLocalIds)` selecting the same fields after the upsert to capture any concurrent insertions and confirm all expected `local_id`s are accounted for.
     4. **Classify each local candidate deterministically without logging PII or `session` payloads:**
        - **Comparison rule (`created_at` and `updated_at` excluded):** Cloud conflict comparison checks strictly the substantive brief state fields—`session`, `title`, `done`, `starred`, `renamed`, `deleted_at`, and `message_times`. `created_at` and `updated_at` **do not participate** in classifying a pre-existing cloud record as matching vs differing (because unsaved `current` briefs carry no historical timestamps, and metadata toggles in BriefReady preserve `updated_at`).
        - **Newly inserted local record:** Present in `insertedLocalIds` returned directly by the upsert. **Never infer that this migration inserted a row merely because it exists in the post-upsert query.**
        - **Pre-existing matching cloud record:** Present in the pre-upsert query and **not** in `insertedLocalIds`, with `session`, `title`, `done`, `starred`, `renamed`, `deleted_at`, and `message_times` all matching the local candidate.
        - **Pre-existing differing cloud record:** Present in the pre-upsert query and **not** in `insertedLocalIds`, where one or more of `session`, `title`, `done`, `starred`, `renamed`, `deleted_at`, or `message_times` differ from the local candidate. Keep the cloud record authoritative (never overwrite it).
        - **Concurrent cloud conflict:** **Absent** in the pre-upsert query, **not** returned in `insertedLocalIds` by the `ON CONFLICT DO NOTHING` upsert, and **present** in the post-upsert query (another tab/device wrote that `(user_id, local_id)` between the pre-upsert read and the upsert). Classify separately as a concurrent cloud conflict and keep the cloud record authoritative (applying the same content-comparison rule if inspecting whether it differs, without overwriting it).
     5. Record non-PII diagnostic counts (`insertedCount`, `preExistingCount`, `cloudConflictDiffCount`, `concurrentConflictCount`, and affected `local_id`s).
   - **Why cloud records stay safe:** Because the strategy remains strictly `ON CONFLICT (user_id, local_id) DO NOTHING`, repeated migrations and concurrent races never create duplicates and never overwrite cloud records.

5. **Preserve Cloud `current_brief_id` Pointer:**
   - Only if there is a valid non-trashed candidate `current.id`, resolve its cloud `briefs.id` (`WHERE user_id = auth.uid() AND local_id = current.id AND deleted_at IS NULL`).
   - Conditionally update `public.profiles.current_brief_id` **only when it is currently `NULL`** (`WHERE id = auth.uid() AND current_brief_id IS NULL`), so an active cloud brief selected on another device is preserved.

6. **Verify Accounted IDs Before Marking Complete (Leave `localStorage` Untouched):**
   - Query `public.briefs` (`SELECT local_id FROM public.briefs WHERE user_id = auth.uid() AND local_id IN (...)`) to confirm every expected non-expired candidate `local_id` exists in PostgreSQL.
   - Write completion marker `briefready:migrated:v1:<auth_uid>:<username_lower> = "1"` **only after all expected IDs are accounted for** in PostgreSQL.
   - **Important distinction:** Existence verification confirms only that every expected `(user_id, local_id)` is present in PostgreSQL; **it does NOT mean local contents replaced pre-existing cloud contents**, because `ON CONFLICT DO NOTHING` intentionally preserves pre-existing cloud rows whenever conflicts occur.
   - Never delete, clear, or mutate any `briefready:*:v2:*` `localStorage` keys.

---

## 4. Database Security Review & Frontend Cutover Requirements

- **Authentication Anchor:** Every policy checks `auth.uid()` from the verified Supabase JWT inside PostgreSQL—never trusting client-supplied user IDs.
- **`profiles.current_brief_id` Ownership & State Isolation:** `profiles_update_current_brief_own` enforces `id = auth.uid()` and verifies any non-null `current_brief_id` exists in `public.briefs` with `b.user_id = auth.uid() AND b.deleted_at IS NULL`, blocking pointing at another user's brief or at a deleted brief.
- **Soft Delete & Hard Delete Pointer Clearing / Non-Reattachment on Restore:**
  - Soft-deleting a brief triggers `trg_briefs_clear_current_on_delete` (`AFTER UPDATE OF deleted_at`), clearing `profiles.current_brief_id` to `NULL` if it pointed to that brief.
  - Hard-deleting a brief from Trash clears `profiles.current_brief_id` via `profiles_current_brief_fk` (`ON DELETE SET NULL`).
  - Restoring a brief (`deleted_at` updated back to `NULL`) only updates `deleted_at` and does **not** alter `profiles.current_brief_id`, so restored briefs return to history without unexpectedly becoming the active workspace brief.
- **Immutable Brief Columns Guard:** `handle_brief_before_update()` rejects updates to `id`, `user_id`, `local_id`, or `created_at` with SQLSTATE `42501`, while preserving `updated_at` on metadata-only edits (`title`, `done`, `starred`, `renamed`, `deleted_at`) and advancing `updated_at := now()` only when `session` changes.
- **`SECURITY DEFINER` & Trigger Hardening:** All `SECURITY DEFINER` functions (`clear_current_brief_on_soft_delete`, `briefready_handle_new_user`, `is_username_available`, `change_my_username`) and trigger functions (`set_profile_updated_at`, `handle_brief_before_update`) pin `pg_temp` last in `search_path` (`public, pg_temp` or `public, auth, pg_temp`), explicitly `REVOKE ALL` from `public, anon, authenticated` before granting minimal required privileges (`is_username_available` -> `EXECUTE` to `anon, authenticated`; `change_my_username` -> `EXECUTE` only to `authenticated`; trigger functions -> no client `EXECUTE` grants).
- **Table-Level vs Column-Level Privileges & Canonical Username Cutover:**
  - `REVOKE ALL ON public.profiles FROM public, anon, authenticated` and `REVOKE ALL ON public.briefs FROM public, anon, authenticated` remove all default/broad privileges.
  - `authenticated` receives **table-level `SELECT`** and **column-level `UPDATE (current_brief_id)`** on `public.profiles` (cannot `INSERT`/`DELETE` `profiles` or `UPDATE` `profiles.username` directly), and **table-level `SELECT, INSERT, UPDATE, DELETE`** on `public.briefs`.
  - **Mandatory Frontend Cutover Rule:** Once the database migration is deployed and the frontend is cut over, all Supabase username changes in [src/lib/auth.ts](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/src/lib/auth.ts) and Account Settings MUST call:
    ```ts
    supabase.rpc("change_my_username", { new_username: newUsername })
    ```
    The old `supabase.auth.updateUser({ data: { username } })` path **must NOT remain** as a primary or fallback username-change mechanism for Supabase users, because `public.profiles.username` is canonical and direct Auth-metadata updates would bypass uniqueness checks, demo-name reservation, and `profiles` synchronization.
- **Full `Session` JSONB Isolation:** `briefs_select_own`, `briefs_insert_own`, `briefs_update_own`, and `briefs_delete_own` restrict all access to `user_id = auth.uid()` (`handle_brief_before_update` also blocks `user_id` reassignment), `profiles` contains no `session` column, `is_username_available` returns only a `boolean`, and `change_my_username` returns only the updated `text` username—so no table or RPC ever exposes another user's `Session` JSONB.
- **No Recursive RLS:** `public.briefs` policies evaluate `user_id = auth.uid()` directly without querying `public.profiles`, preventing circular policy evaluation when `profiles` checks `briefs`.

---

## 5. Verification & Safe Non-Cascading Rollback Procedures

### Verification After Running `step-6-schema.sql`
1. Confirm **Section 8 (`8A`–`8F`)** passes every check with zero `'FAIL'` rows: `auth_users_without_profile = 0` (`8A`), `8B.1`/`8B.2` report `'PASS'` for `briefready_on_auth_user_created` (`tgtype = 5`) and all 3 BriefReady table triggers, `8C.1`/`8C.2` report `'PASS'` across all 7 standalone indexes (`is_constraint_backed = false`, including `profiles_username_lower_uidx`), `8D` confirms `rowsecurity = true` and all 6 policy checks return `'PASS'` with no unexpected policies, `8E.1`–`8E.3` report `'PASS'` across every table, column, and exact function identity-signature ACL, and `8F.1`–`8F.3` confirm both ordinary tables, all 17 columns/defaults, and all 11 validated constraints return `'PASS'`.
2. Test `select public.is_username_available('test_user_123');` returns `true`, while reserved demo names (`select public.is_username_available('demo_freelancer');`, `select public.is_username_available('DEMO_STUDIO');`) and invalid names return `false`.
3. Verify as two separate authenticated users that User A cannot `SELECT`, `UPDATE`, `DELETE`, or set `current_brief_id` to any brief UUID belonging to User B.
4. Verify soft-deleting User A's current brief clears `profiles.current_brief_id`, and restoring it keeps `profiles.current_brief_id = null`.

### Safe BriefReady-Only Rollback Plan (No `CASCADE`) & Signup Recovery

> **WARNING — IRREVERSIBLE CLOUD-DATA LOSS & MANDATORY BACKUP/RESTORE VERIFICATION:**
> - Dropping `public.briefs` **permanently deletes all cloud brief, history, and trash records** stored in that table.
> - Dropping `public.profiles` **permanently deletes all corresponding cloud profile records** (canonical usernames and `current_brief_id` pointers).
> - Keeping browser `localStorage` untouched **does NOT protect cloud records**: any cloud-created briefs, edits made on other devices, or records updated after migration will be permanently lost.
> - **Before initiating any rollback:**
>   1. Export/back up the **complete row data** from both `public.profiles` and `public.briefs` (**including the full `session` JSONB**, `message_times`, and all columns), **and retain the schema/DDL required to restore both tables** (constraints, indexes, triggers, RLS policies, grants, and RPCs).
>   2. **Store backups securely** (encrypted at rest with restricted access; never commit to Git or paste into logs) because `briefs.session` contains original client messages and masked-value PII mappings.
>   3. **Verify an actual restoration procedure** (e.g., restore both DDL and exported data into an isolated test/staging database or temporary schema and confirm row counts, foreign keys, and `session` JSONB integrity)—**merely checking that exported files exist or are readable is NOT sufficient**.
> - **Do NOT proceed with rollback** unless a verified recovery backup (including a tested restoration procedure) exists or the loss of all cloud data in both tables has been explicitly accepted.
> - **A successful schema rollback does NOT restore deleted cloud data.**

**Mandatory Safety & Ownership Rules for Rollback:**
1. **Keep Supabase Auth signups disabled at the Supabase Auth project configuration level throughout the entire rollback.**
2. **Never run an unconditional `DROP ... IF EXISTS` script across an unverified database.** `IF EXISTS` only suppresses errors when an object is missing—it provides **zero** ownership protection and will blindly drop an unrelated object that shares the same name.
3. **Verify object ownership before generating rollback SQL:** Review your Phase A pre-deployment ownership preflight snapshot alongside a live read-only catalog inspection (Step A below).
   - Drop **only** objects positively confirmed (by definition, signature/body, table comments, constraints, and pre-deployment absence) as created by this BriefReady migration.
   - **If ownership of any object cannot be positively established, omit that object from the rollback script and stop for manual inspection.** Do not drop any object solely because its name matches.
   - Preserve all unrelated pre-existing objects even if they share an expected name, as well as unrelated Supabase Auth objects, triggers, functions, and extensions (`pgcrypto`, `pg_trgm`).
4. **No `CASCADE` and single transaction:** Assemble the deployment-specific drops without `CASCADE` inside `BEGIN; ... COMMIT;`. If PostgreSQL raises a dependency error (`cannot drop ... because other objects depend on it`), execute **`ROLLBACK;` immediately**, **keep Supabase Auth signups disabled**, and inspect `pg_depend` manually before taking any further action.
5. **Post-rollback verification before restoring signups:** After rollback commits successfully, verify that `briefready_on_auth_user_created` is absent from `auth.users` (and `public.briefready_handle_new_user()` is absent). **Only after confirming absence**, restore the previous Supabase Auth signup setting if returning to the pre-migration application state. If rollback fails, **keep signups disabled** until the database state is inspected and resolved.

#### Step A — Read-Only Rollback Ownership Inspection (Run Before Generating Rollback SQL)
Run the following read-only `pg_catalog` / `pg_policies` inspection queries before constructing any rollback SQL. None of these queries modify database state.

```sql
-- 1. Tables: existence, relation type, owner, RLS settings, and table comments
select
  n.nspname as schema_name,
  c.relname as table_name,
  case c.relkind
    when 'r' then 'ordinary table'
    when 'p' then 'partitioned table'
    when 'v' then 'view'
    when 'm' then 'materialized view'
    when 'f' then 'foreign table'
    else c.relkind::text
  end as relation_type,
  pg_get_userbyid(c.relowner) as owner,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced,
  obj_description(c.oid, 'pg_class') as table_comment
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'briefs')
order by c.relname;

-- 2. Columns: column names, types, nullability, defaults, and comments
select
  c.relname as table_name,
  a.attnum as column_position,
  a.attname as column_name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) as data_type,
  a.attnotnull as not_null,
  pg_get_expr(ad.adbin, ad.adrelid) as default_expr,
  col_description(c.oid, a.attnum) as column_comment
from pg_attribute a
join pg_class c on c.oid = a.attrelid
join pg_namespace n on n.oid = c.relnamespace
left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
where n.nspname = 'public'
  and c.relname in ('profiles', 'briefs')
  and a.attnum > 0
  and not a.attisdropped
order by c.relname, a.attnum;

-- 3. Constraints: associated table, constraint name, type, and definition
select
  c.relname as table_name,
  con.conname as constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'f' then 'FOREIGN KEY'
    when 'u' then 'UNIQUE'
    when 'c' then 'CHECK'
    when 'x' then 'EXCLUSION'
    else con.contype::text
  end as constraint_type,
  pg_get_constraintdef(con.oid, true) as constraint_definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'briefs')
order by c.relname, con.contype, con.conname;

-- 4. Indexes: associated table, definition, uniqueness, validity/readiness,
--    and whether the index backs a constraint (pg_constraint.conindid)
select
  t.relname as table_name,
  i.relname as index_name,
  idx.indisunique,
  idx.indisprimary,
  idx.indisvalid,
  idx.indisready,
  (con.oid is not null) as is_constraint_backed,
  con.conname as backing_constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'u' then 'UNIQUE'
    when 'x' then 'EXCLUSION'
    else con.contype::text
  end as backing_constraint_type,
  pg_get_indexdef(i.oid) as index_definition
from pg_index idx
join pg_class i on i.oid = idx.indexrelid
join pg_class t on t.oid = idx.indrelid
join pg_namespace n on n.oid = t.relnamespace
left join pg_constraint con
  on con.conindid = i.oid
 and con.conrelid = t.oid
where n.nspname = 'public'
  and t.relname in ('profiles', 'briefs')
order by t.relname, i.relname;

-- 5. Triggers on auth.users (BriefReady signup trigger) and BriefReady tables
select
  n.nspname as schema_name,
  c.relname as table_name,
  t.tgname as trigger_name,
  t.tgtype,
  t.tgenabled,
  pn.nspname || '.' || p.proname as function_name,
  pg_get_triggerdef(t.oid, true) as trigger_definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
join pg_namespace pn on pn.oid = p.pronamespace
where not t.tgisinternal
  and (
    (n.nspname = 'auth' and c.relname = 'users' and t.tgname = 'briefready_on_auth_user_created')
    or (n.nspname = 'public' and c.relname in ('profiles', 'briefs'))
  )
order by n.nspname, c.relname, t.tgname;

-- 6. Functions: owner, security context, config (search_path), signature, and body
select
  p.proname as function_name,
  pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer,
  p.proconfig as config_settings,
  pg_get_function_identity_arguments(p.oid) as args,
  pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'briefready_handle_new_user', 'change_my_username', 'is_username_available',
    'clear_current_brief_on_soft_delete', 'handle_brief_before_update', 'set_profile_updated_at'
  )
order by p.proname;

-- 7. RLS policies: table, policy name, command, roles, permissiveness, USING, WITH CHECK
select
  tablename,
  policyname,
  cmd,
  roles,
  permissive,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'briefs')
order by tablename, policyname;
```

**How to Compare Ownership Evidence Before Assembling Rollback SQL:**
Compare **every** row returned above against **both** (a) your saved **Phase A pre-deployment snapshot** and (b) **[step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql)**:
- Confirm the object did **not** already belong to an unrelated service/schema in the Phase A pre-deployment snapshot.
- Confirm exact structural fidelity: `profiles`/`briefs` relation kind (`ordinary table`), expected owner, exact columns/types/defaults/RLS state, exact constraint types and definitions, exact index definitions and validity/readiness, exact trigger attachment/`tgtype`/target function, exact function arguments/`security_definer`/`search_path` config/body, and exact RLS policy commands/roles/expressions.
- **Important:** Matching object names, comments, or definitions alone do **not** establish ownership (for example, another service could create a `public.profiles` table or function with a similar comment or structure). If ownership of any object remains uncertain, **omit that object from the rollback script and stop for manual inspection.**

#### Step B — Reviewed Deployment-Specific Rollback Template (Assemble Only Confirmed BriefReady Objects)
Only **after** cloud backups are verified (or cloud data loss is explicitly accepted) **and** every item below has been positively confirmed in Step A + Phase A as created by this BriefReady migration, include **only those confirmed objects** in a deployment-specific script (omitting any line whose object was absent or whose ownership could not be proven):

**Index Removal Rule (Standalone vs. Constraint-Backed Indexes):**
- **Constraint-backed indexes** (`is_constraint_backed = true` in Step A Query 4, where `pg_constraint.conindid` points to the index—such as `profiles_pkey` or `briefs_pkey`) belong to their owning constraint and **must NOT** be dropped independently with `DROP INDEX`; they must be removed only through their owning constraint (or when dropping the confirmed owning table).
- **Standalone indexes** (`is_constraint_backed = false`) may be dropped with `DROP INDEX`, **only after** verifying both that the index is standalone and that it is positively confirmed as created by this BriefReady migration.

```sql
-- DEPLOYMENT-SPECIFIC TEMPLATE:
-- Include ONLY statements for objects positively confirmed via Step A + Phase A
-- as created by this BriefReady migration. Do NOT add CASCADE or use blanket
-- DROP ... IF EXISTS across unverified objects.
begin;

-- 1. Confirmed BriefReady-owned triggers
drop trigger briefready_on_auth_user_created on auth.users;
drop trigger trg_briefs_clear_current_on_delete on public.briefs;
drop trigger trg_briefs_before_update on public.briefs;
drop trigger trg_profiles_updated_at on public.profiles;

-- 2. Confirmed BriefReady-owned RLS policies
drop policy "profiles_select_own" on public.profiles;
drop policy "profiles_update_current_brief_own" on public.profiles;
drop policy "briefs_select_own" on public.briefs;
drop policy "briefs_insert_own" on public.briefs;
drop policy "briefs_update_own" on public.briefs;
drop policy "briefs_delete_own" on public.briefs;

-- 3. Confirmed BriefReady-owned RPC and trigger functions (no CASCADE)
drop function public.briefready_handle_new_user();
drop function public.change_my_username(text);
drop function public.is_username_available(text);
drop function public.clear_current_brief_on_soft_delete();
drop function public.handle_brief_before_update();
drop function public.set_profile_updated_at();

-- 4. Confirmed BriefReady-owned cross-table foreign key
alter table public.profiles
  drop constraint profiles_current_brief_fk;

-- 5. Confirmed BriefReady-owned standalone indexes ONLY
--    (Include each DROP INDEX only if Step A Query 4 confirms
--     is_constraint_backed = false AND BriefReady migration ownership;
--     never drop constraint-backed indexes with DROP INDEX)
drop index public.briefs_title_trgm_idx;
drop index public.briefs_trash_user_deleted_idx;
drop index public.briefs_active_user_starred_idx;
drop index public.briefs_active_user_created_idx;
drop index public.briefs_active_user_updated_idx;
drop index public.briefs_user_local_id_uidx;
drop index public.profiles_username_lower_uidx;

-- 6. Confirmed BriefReady-owned tables in dependency order (no CASCADE;
--    aborts safely if any unexpected external dependency exists)
drop table public.briefs;
drop table public.profiles;

commit;
```

#### Step C — Post-Rollback Trigger Absence Verification (Before Restoring Signups)
Run while Supabase Auth signups are still disabled:

```sql
select count(*) as remaining_briefready_signup_triggers
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'auth'
  and c.relname = 'users'
  and not t.tgisinternal
  and t.tgname = 'briefready_on_auth_user_created';
```

- **Expected:** `remaining_briefready_signup_triggers = 0`.
- **Only after** this check returns `0` (and `public.briefready_handle_new_user()` is confirmed absent), restore the previous Supabase Auth signup setting if returning to the pre-migration state. If rollback failed or `remaining_briefready_signup_triggers > 0`, **keep signups disabled** and inspect `pg_depend` manually.

*(Note: Extensions `pgcrypto` and `pg_trgm`, along with all unrelated Supabase Auth hooks, functions, and schemas, are intentionally preserved.)*

---

## 6. Assumptions & Limitations

1. **Direct Supabase Signup Trigger Behavior:** With `briefready_on_auth_user_created`, if two users race for the exact same username at the same millisecond (or submit a reserved demo username bypassing client checks), `profiles_username_lower_uidx` / `briefready_handle_new_user()` rejects the insert, causing `supabase.auth.signUp()` to fail with a database save error. The frontend signup handler should check reserved names upfront and re-check `is_username_available()` on trigger errors to show a clear message.
2. **Legacy `localStorage` Usernames Before Migration:** If a user previously renamed their username locally before Step 6, only briefs under their current `localStorage` username key (`briefready:*:v2:<username>`) are discovered automatically during migration unless older keys are mapped explicitly.
3. **30-Day Trash Purge Scheduling Moved to Step 11:** Step 6 intentionally left Section 9 unexecuted. Server-side automatic 30-day permanent deletion (`pg_cron` job `briefready_purge_expired_trash`, `public.purge_expired_trash()`, and `trg_briefs_prevent_expired_restore`) is specified in the additive Step 11 migration ([step-11-trash-cleanup.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-11-trash-cleanup.sql) and [step-11-trash-cleanup.md](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-11-trash-cleanup.md)).
4. **Account Deletion Still Deferred:** Deleting `auth.users` still requires a future authenticated FastAPI endpoint using `SUPABASE_SERVICE_ROLE_KEY`; `ON DELETE CASCADE` on `profiles` and `briefs` is already prepared for it.
5. **No Database Changes Applied Yet:** Nothing in [step-6-schema.sql](file:///c:/Users/Najuk/Hackathon_BriefReady/briefready/docs/supabase/step-6-schema.sql) has been executed against Supabase.
