# Organisation thesaurus — phase 1 (2026-12-05)

- [x] Phase 6 (2026-12-07, docs/org-glossary-plan.md §13): platform starter packs — shared concepts for IT, telecom, AI/data, cloud, cybersecurity, automotive/semiconductor, ERP, QA, project/service management, recruitment terms (employment type, work mode, EU Blue Card, work permit) and spoken languages, seeded at the platform layer by the thesaurus sweep (`src/lib/thesaurus-packs.ts`, `scripts/thesaurus-packs.ts`); search and requirement linking see the platform layer; the Glossary lists platform labels and an approve/block becomes the organisation's own audited copy; an abbreviation two sectors share (SOC/SoC) counts for a CV only with that sector's other evidence; CEFR language level read from CVs by AI (`lang_level`, migration 0128; `language_levels` feature, no text patterns) and checked against the level a requirement asks. Follow-up: a JD's structured language levels (CEFR from the parser) reach matching by concept (`withJdLanguages`) and reach the AI review; talent-acquisition pack (sourcing, screening, shortlisting, submission, onboarding, ATS, RPO). Organisation duplicates of platform concepts are merged after an AI same-concept check (`adoptPlatformConcepts`); search follows only usable labels.

- [x] Each organisation has a thesaurus (docs/org-glossary-plan.md): concepts with typed labels — abbreviation (matched case-sensitively, so "RAN" never matches the verb "ran"), synonyms and translations — plus relations and the concepts each requirement names (`thesaurus_*`, `requirement_concepts`, migration 0118; `src/server/thesaurus/thesaurus.server.ts`).
- [x] Built once per organisation in the background (`scripts/thesaurus-build.ts`): abbreviation pairs written in CVs and requisitions ("Radio Access Network (RAN)", kept only when the letters are the words' initials; trusted once seen in 3 documents), each requirement linked to the concepts it names, translations for languages at least 3 CVs are written in.
- [x] Profile matching searches each requirement's concepts alongside the role's AI terms; spoken languages are left to the review. Pilot tenant: RAN or Radio Access Network finds the same 115 CVs; good CVs reached by the keyword pass rose from 377 to 430 of 545 with a 27% longer review queue.
- [x] Strong CVs the keyword pass missed suggest new labels, used once the HR head or CBO approves them on the Glossary page (`/glossary`); decisions are audited (`glossary.label_*`).
- [x] Phase 2: the copilot and talent search read keywords through the same lookup — new copilot tool `cv_keyword_search`; `cv_document_language`, `check_talent_availability` and `search_talent_pool` expand each keyword through the thesaurus with abbreviations matched as written (copilot agent 1.3.4, requisition 1.13.1, intake 1.8.1); the Talent pool search finds CVs that mention a glossary term in any form (branch `feat/pool-thesaurus-search`, on the server-paged pool). Pilot tenant: RAN → 113 CVs in the copilot and the Talent pool (the copilot had answered 20).
- [x] Phase 3: the thesaurus grows on its own. The CV-processing job (every 2 minutes) reads CVs and requisitions it has not seen (`thesaurus_documents`, ids only — each counts once), adds their abbreviation pairs to the counts so a pair becomes trusted at its third document, links roles that have no links yet (tried once; matching re-links when requirements change), and translates for any language that reaches 3 CVs. The one-time build is the same sweep run to the end.
- [x] Concepts from every CV's skills: skill spellings seen in at least 2 CVs are grouped by AI into concepts (80 per call, `thesaurus_learn`; ambiguous members kept hidden and unused), then tidied without AI — one abbreviation belongs to one concept (the one whose name spells it, so NOC joins Network Operations Center), spoken languages are marked as languages and never searched, and one-word spellings found in over 10% of CVs are kept but not searched. Pilot tenant: 1,149 → 3,820 concepts; search pairs (JavaScript/JS, Power BI/PowerBI, NOC…) now find the same CVs both ways (average overlap 82% → 94%); matching sends 414 of 545 good CVs for review instead of 377, for 15% more AI reviews.
- [x] Other-language spellings are filed under their language, not as English names: grouping and requirement linking name each spelling's language, and a CV-skill spelling moves only when at least half the CVs listing it are written in that language (loanwords such as Hammam stay searchable everywhere). The one-time build refiles older labels (`relabelLanguages`). Pilot tenant: Teamfähigkeit, Kundenorientierung, Inbetriebnahme, Resolución de problemas and 13 more refiled.
- [x] Names that are not skills are screened out: each concept is checked once (AI, `thesaurus_learn`) for employers, universities, banks, public bodies, places and people; they become kind `organisation` and their labels are blocked unless a job requirement names them. Products and professional bodies that stand for a qualification stay (Datadog, Ciena, ACCA, CIPD, PMI). They show on the Glossary only under Blocked or in a search, so the HR head can undo a wrong call. Pilot tenant: 155 of 3,771 concepts (311 labels) blocked; search and matching results unchanged.
- [x] Recall test is a release gate (`bun run thesaurus:recall`, `src/server/thesaurus/recall.server.ts`): fixed searches through the shared lookup and the matching pass (must agree and not drop), pair overlap, matching recall of AI-rated good CVs, reviews per good CV (≤ +10%), and screened-out names still searchable (must be 0). No AI calls; baselines outside the repository; the build script runs it; the comparison rules are unit-tested in CI. Pilot tenant baseline: RAN 113/115, 414 of 545 good CVs, 2,293 reviews, noise 0.
- [x] Low-confidence labels are checked in the background (`src/server/thesaurus/verify.server.ts`, feature `thesaurus_verify`), never during a search. For each concept with `suggested` labels (mostly abbreviation pairs written out in one or two CVs): pool evidence (do CVs using the abbreviation alone list the same kind of skills as CVs writing the full name?), AI-review evidence when a requirement links the concept, and a batched research call on the terms only (standard abbreviation? skill, experience term or not searchable? other meanings?). Fixed, unit-tested rules promote, block or leave the label for the HR head with a one-line reason shown on the Glossary; a term the organisation's own job descriptions use is never blocked; hidden ordinary words and a person's decisions are never touched. Runs one batch per sweep tick and to the end in the one-time build; the recall gate guards it.
- [ ] Next: platform layer shared across organisations, client-private terms (phase 4).

# Intake ends with one shortlist decision (2026-12-04)

- **One decision from the Intake & matching agent** (1.9.0): instead of shortlisting by itself and then proposing a rejection batch, it ranks the role's candidates and proposes one **final shortlist** (`request_approval` subject `shortlist`: up to 60 candidates in rank order, each with a one-line reason; normally 15–20). The hiring desk and workflow card shows the top 20 with **Show next 20** (up to 60); everyone is ticked, untick to leave someone off, then **Shortlist N candidates**. Approving moves the ticked to Shortlisted as the decider (anyone who moved meanwhile is skipped); unticked candidates already shortlisted go to Kept for later; **Not now** moves nobody. The agent never proposes rejections and no longer has `move_candidate` — candidates below the bar stay Scored, below bar and only a person rejects, from the pipeline. A decided rejection batch kept in full now reads **Kept everyone** instead of Declined. `request_approval` gained the subject, so every agent using it took a patch version (no behaviour change).

# Workflow-only organisations and agent decision cards (2026-12-03)

- **Workflows only** (platform setting on a template/custom workflow profile, `settings.workflowsOnly`): the organisation hires through its granted workflow alone — the hiring desk opens on the workflow, free conversations are refused server-side (`startDeskConversation`, `sendDeskMessage`), the copilot's `start_agent` refuses (copilot 1.3.3), and event- and sweep-started agent runs are skipped (`orchestrator.server.ts`; the follow-up agent still chases open requests). Set only by a platform super user in the apply step (audited); the organisation's own settings save refuses it.
- **Faster CV scoring**: `scoreUnscored` scores up to four CVs at once (daily cap decided first, so it stays exact) — a 10-CV batch took 109 s one at a time.
- **Faster workflow steps**: agents a person waits on reason briefly per turn (`thinking: "low"` on the definition; Requisition 1.12.0, JD 1.8.0) — a requisition turn spent ~107 s on 14.6k hidden reasoning tokens to write a 1 KB draft. The Requisition agent batches independent calls into five turns instead of nine.
- **Approvals that name candidates show them by name**: a request such as "Invite 5 past candidates" lists each person (name, years, location) with a tick box instead of raw ids, in the hiring desk, the Agents page and workflow threads alike; approving sends only the ticked people (`candidatePicks`, org-scoped). Id fields never appear in a request's detail lines.
- **Deploys no longer stall running agents**: on SIGTERM/SIGINT the app puts the runs it is driving straight back in the queue (no attempt counted), so another replica resumes them on its next tick instead of after the 10-minute lease.
- **Workflow runs read like the chat** (migration 0108): each run gets its own thread (`hiring_conversations.kind = workflow`, `workflow_run_id`); every agent the run starts or joins posts its cards there, so the workflow window shows the chat's task cards, rejection batches and ranked shortlist instead of raw tool input. The thread never starts agents (`startForThread` refuses, `sendDeskMessage` refuses, the chat's drivers only see `kind = hiring`). Starting a workflow by hand now loads the agent registry first, so a fresh server no longer fails with "Unknown agent".
- **Only real workflows can be applied**: the Platform → Workflow list shows a workflow only when it has a saved published version with at least one agent step, and apply refuses one without ("no published agent steps"). `workflow-profile.test.ts` now deletes the workflows it creates.
- **Workflow results**: the workflow window lists the role's candidates best match first (score, matched and missing skills, stage, link to the CV), rejected ones folded away.
- **Delete**: a workflow run can be deleted from the hiring desk by the HR head or CBO (live run stopped first; `workflow_runs.deleted_at`, migration 0107; audited `workflow.run.deleted`). In the platform console, Delete removes a workflow that never ran or published and archives one with history; refused while an organisation's profile runs it.
- **Rejection batches as rows**: the Intake & matching agent's rejection request shows one row per candidate (name, score, stage in words, reason) in the workflow window, Waiting for you and the hiring desk, instead of a text list with internal stage names. Unticking a candidate keeps them (`keep` on the approval; the rest are rejected as before, step-up unchanged).
- **Intake & matching agent 1.8.0**: extra experience is never a rejection reason alone, listed alternatives count as either one, and a pipeline almost nobody meets is flagged as a too-narrow requisition instead of rejected in bulk. New eval scenario.

# Content templates — branded JDs + tenant workflow profile (2026-11-27)

Candidate Identification platform work, rows 0 and 5 (`docs/candidate-identification/`, design in `docs/candidate-identification/track-b-design.md`):

- **Tenant workflow profile (B1)**: `org_workflow_profiles` (migration 0094; absent row = full pipeline) applied by a platform super admin per organisation; the resolved capability set (`src/lib/capabilities*.ts`) gates nav, routes, server functions (`requireCapability`, B1b) and agent tools (B1a) — enforced by the strict completeness sweep; template/custom profiles fail closed if their workflow loses publication or its grant; governance-only settings (approval gate vs auto-approved bulk requisitions, duplicate lookback, pay tolerance) with step-up on `auto_approved`; switching never deletes data and every change is audited.
- **Branded JD templates (B2)**: the `jd` template config carries accent, letterhead/footer lines, writing style and font; import from a sample file now fences the sample as untrusted data and starts the analyst prompt with the injection rules (fixing a pre-existing unfenced path — invariant called out in the PR); writing style, boilerplate and instructions render into generation prompts inside `untrusted_data` fences; save-time config validation; `writeAudit` on template save/delete/default; branded PDF and Word export of every JD from the requisition page (`docx` npm, covered by the bundle-import guard's build-time check).
- **CV templates (M1–M3, 2026-12-02, docs/cv-template-scope.md)**: `cv` template kind (migration 0103 widens the kind check), import from a sample CV, editor with anonymise; `cv_format` AI feature through the gateway with the CV fenced and zod-validated output; no-new-facts check drops anything not in the CV and reports it; review dialog beside the original; branded PDF/Word export reusing the JD renderers; export audited and edits captured. Next: M4 shortlist bulk export and platform stock templates, M5 agent tool.
- **CV template layout from Word samples (2026-12-02)**: profile table, label shading and header/footer notices read from the .docx (no AI) and rendered in the PDF/Word exports; `availability` / `visaStatus` added to the fact-checked CV.
- **CV templates (M4–M5, 2026-12-02)**: platform stock CV templates; formatted-CV drafts (migration 0104, erased with the candidate) reopened in Format CV and used as the training-feedback original; shortlist zip export of branded PDFs; Intake & matching agent 1.6.0 `submit_formatted_cvs` (drafts only) with eval scenario and health rule `cv_format.facts_dropped`.
- **Bulk JD import + semantic duplicate check (B3)**: `/jd-import` with server-side import items, `jd_requirement_profiles`, `requisitions.external_job_code` (indexed, not unique) and a per-tenant `sector_taxonomy_terms` list seeded with a platform default (migration 0097); new AI features `jd_requirements` and `jd_duplicate_check`; lightweight requisitions at the approval gate by default, auto-approved only under an audited governance policy (`policyAuditId` on the trail, `requisition.auto_created` audit); recruiter decisions recorded as `jd_duplicate_review` training feedback linked to the comparison through a new requisition subject in `latestInferenceFor`. Follow-ups: B3b (semantic check on the single-JD import), legacy-JD profile backfill.

# Roadmap

## Tester sheet replay on Manning Global data (2026-12-19)

- [x] NEW-R4: after a new JD version, scores made against the earlier one are labelled on the matching page and plain Score judges them again.
- [x] TC-57: an archive item that finished is never overwritten by a late retry (it showed "Failed — staged file is no longer available" for CVs that had been imported).
- [x] NEW-R19: imported CVs without an address get no e-mail queued; the profile, pool panel and pool CSV show no stand-in address.
- [x] TC-60 / TC-64 / TC-49 / TC-X1 / TC-40 / TC-62: matching filters kept in the URL; status and billing codes shown as words; open experience bands read "10+ yrs" (also in the pool-ranking prompt); impossible candidate ids show "Candidate not found"; raised titles 2–200 characters like edits; nonce hydration warning silenced on the two head scripts.
- Follow-ups noted: free-text gender / date-of-birth lines still reach the scorer (the scorer is told to ignore them); TokenPicker fast-click race; prefilled default budget on Raise requisition.

## Requisition access fixes (2026-12-18, recruiter test findings)

- [x] TC-43: budget and pay band reach only the requisition's creator, its hiring manager, department heads, HR heads, the CBO and owners; others get nulls and `pay_hidden` from the server and see "Pay band visible to the role's owner and approvers". Scoring reads the band from the database by `requisitionId`, never from the browser. Requisition cards show "Budget: Hidden" to them, and "Not set" when a role has no budget, never ₹0. Follow-up: agent tools and the screening kit still read the band server-side for whoever runs them.
- [x] NEW-R18: Users & roles and Integrations are owner, HR head and CBO only, on the server and the page.
- [x] TC-29: the creator corrects a requisition while it waits for the department head, before any approval (audited).
- [x] TC-30: JD import takes pasted text through the same import path as a file.
- [x] TC-40: role title checked in the desk correction form; server validation errors shown as one plain sentence.

## Row-level security (2026-12-12, docs/security/rls-design.md)

- [x] M0 design: role split, per-statement org context, `systemDb` allow-list
- [x] M1: `withOrg` org scope wired into tenant middleware; each `db` statement pipelines `BEGIN; set_config('app.org_id'); …; COMMIT` on a reserved connection (one round trip, no measurable overhead locally); `systemDb` / `DATABASE_URL_SYSTEM`; roles `atsiq_app` / `atsiq_system` / `atsiq_readonly` (migration 0138)
- [x] M2a: policies generated from the drizzle schema (`bun run rls:gen`, 143 tables + `org_pool_shares`; platform vocabulary readable by all) into `drizzle/rls/{enforce,shadow,off}.sql`; CI checks they are current and proves isolation as `atsiq_app` (`scripts/rls-enforce.test.ts`); `RLS_SHADOW=<file>` records unscoped tenant statements; `withOrg` starts lazy queries inside the scope
- [x] M2b: every entry point outside tenant middleware is scoped: `withSystem` for cron/public/auth/hosted API paths, platform admin, membership lookups, 28 token-gated public functions, invitations and organisation creation, consortium pool reads and the voice worker; sign-in-only functions use `requireIdentityInOrg` (allow-list in docs/security/rls-design.md §2b)
- [x] M3 (code): migration 0139 enables RLS (not forced — the owner runs migrations and the system pool) on 143 tables + `org_pool_shares` and repeats the role grants; CI coverage check (`scripts/check-rls-coverage.ts`) and isolation test on the migrated database; Helm `postgres.appRole` creates `atsiq_app` as a CNPG managed role; runbook `docs/security/rls-cutover.md`
- [x] M4: public link functions run in the link's organisation (`linkScope`, `src/server/link-scope.ts`); each agent run and outbox email runs in its own organisation; CI allow-list for `withSystem` / `systemDb` (`scripts/check-system-scope.ts`)
- [ ] M4 follow-up: narrow the remaining cron loops (CV processing, distribution, syncs, screening prep, board polling, inbox) to `withOrg(row.orgId)`
- [ ] M3 (prod): create the `atsiq_app` secret, enable `postgres.appRole`, migrate, switch `DATABASE_URL` to `atsiq_app`
- [ ] M4: coverage CI check, `systemDb` import lint

## Interviews from the hiring desk chat (2026-12-10)

- Shipped: the chat answers when a round is, moves it (time, lead, panel) with the person's reason, records a round that did not happen, and cancels — through the Interviews page's cores. Forward hiring decisions followed the same day (select / next round / hold / reject, by the people who decide).

## Interview scheduling guards (2026-12-10, RCA REQ-2026-003)

- Shipped: one live coordinator run per application (migration 0130), no double booking per level, re-offer cap (2 a week, then a person picks), panel agreement needs answers, brief dedupe per time, escalations skip the round's own people, daily decision-waiting chase, unconfirmed-candidate alert 3 hours before, three health rules, Interview coordinator 2.9.0 with an eval that verifies no second live round.
- Shipped (closing the time, 2026-12-10): a time the panel suggests goes to the candidate when it is at least 2 hours away (same-day included; nearer, the desk is told why); the re-offer cap counts only since the round last did not happen and never stops while the panel has suggested a time; a stop is recorded (`interview.time_unagreed`) and every round with no time booked or on offer for 12 hours is chased daily to the deciders with a ready hiring-desk line; critical health rule `interview.round_without_time` (24 hours). Next: a per-round negotiation engine (parallel asks, deadline-driven plan, channel escalation on silence, commitment level, live state in the desk chat).
- Shipped (N1, docs/round-negotiation-plan.md): `round_negotiations` (migration 0131) — one live record per candidate round (status seeking → proposed → panel agreed → candidate agreed → closed, or handed off; commitment 0–4; proposed times; panel and candidate answers; next step and deadline; owner; target; timeline), derived from offers, answers, bookings and calls on every change and by the agent tick; open rounds backfilled on first tick. No behaviour change yet.
- Shipped (N2): deadlines worked back from the slot (a candidate must pick 2 hours before the earliest time); an escalation ladder per overdue step (migration 0132: at the deadline the step's owner acts again — `interview.time_needed` asks the Interview coordinator for times, an e-mailed candidate is phoned, or the desk is told; 2 hours later or past the 24-hour target the deciders are e-mailed and the desk told with the booking line; then daily), replacing the 12-hour unbooked chase; critical health rule `interview.negotiation_overdue`.
- Fixed (2026-12-11, Sweatha L2): one source of truth per round — booking or moving a round (chat, Interviews, agent, panel change) closes every other open time offer for it (e-mails withdrawn, panel questions superseded, waiting scheduling calls stopped), so a late panel answer can no longer send the candidate a second time; the hiring desk checks availability without booking, changes a round's length, checks the panel is free before booking, and says when nothing would change instead of re-sending invites.

## One live pipeline per candidate (2026-12-09)

- Shipped: closing a role closes its open applications (Kept for later,
  "Role closed") and cancels waiting screening calls; agents skip candidates
  interviewing or holding an offer in another open role; a second open role
  with the same title, department and location is refused; the Hiring desk and the
  dialler never screen for a role that is not open (PR #224). Intake 1.9.3,
  Sourcing 1.0.8.
- Next: backfill — close the open applications of roles closed before this.

## Talent pool paged on the server (2026-12-04, perf plan Phase 2)

- [x] The Talent pool page asks the server for one page of 100 rows (`poolPage`, `src/lib/pool.functions.ts`, org-scoped). Filtering uses the same views, search and column filters as before (`src/lib/pool-table.ts`). The server also returns the counts, the filter options and the ids of every match, so select-all and bulk actions still cover the whole result. "Show more" loads the next page. CSV export asks for the whole filtered list. The page no longer downloads every candidate, application, score and verification. "Incomplete parsing" now counts work history from the stored history length; the slim list had been flagging everyone.
- [ ] Next: home summary in SQL, and a single call per candidate page for cost and negotiation data.

## Agent grants per organisation (2026-12-04)

- `org_agent_grants` (migration 0109): an organisation runs only the stock agents the platform granted, those its granted workflows use, and Aditi; the rest show **Locked** in Agent settings. Enforced in `loadPolicy`, `startRun`, each run leg and `saveAgentPolicy`; platform Organisations → **Agents** dialog grants and revokes (audited); approving a registration grants the standard hiring set. Existing organisations keep every agent they had switched on. Health rule `harness.agent_locked`. Next: an organisation-side "Request access" on a locked agent.

## Candidate identification — row 1, candidate identity (2026-11-27)

- Plan: `docs/candidate-identification-plan.md` (row 1 of the execution table);
  design: `docs/candidate-identification/track-a-design.md`
- [x] Normalised strong identity keys per organisation (email, E.164 phone, LinkedIn/GitHub,
      CV file hash, external id) in `candidate_identity_keys`, unique per organisation per key;
      placeholder addresses key separately so email-less captures dedupe as before
- [x] One identity module (`src/server/candidates/identity.server.ts`): strong-key auto-merge
      (per-organisation switch), shared contact details and fuzzy name + career-timeline evidence
      → merge review queue; nothing fuzzy merges automatically
- [x] Reversible merges: the absorbed row becomes a tombstone (`candidates.merged_into_id`),
      `candidate_merges.undo_snapshot` holds every re-pointed and deleted child row; undo restores
      original ids and dates and refuses when a moved record changed after the merge; every merge,
      undo, decision and threshold change is audited
- [x] Merge review screen at `/candidates/merge-review`: side-by-side pair with the signals
      that fired, survivor swap, Merge (step-up) / Keep separate (demotes the collision to a
      `shared_*` key so the detail never auto-merges anyone again)
- [x] Per-organisation thresholds (`candidate_identity_settings`): auto-merge switch, fuzzy
      high/low thresholds, default phone region — DB defaults, no backfill
- [x] A1b: all candidate-creating intake paths route through the module — intake core
      (upload, inbox, board, capture), public apply (lookup-only: links the application,
      never mutates, conflicting evidence queues a review), IJP apply (the raw-email lookup
      is gone), recruiter manual add (a collision queues a review instead of silently
      duplicating), provider search import (the external-id upsert stays as a signal key);
      the talent-pool bulk merge goes through the reversible core; tombstoned rows are
      invisible to the pool-match sweep, talent search, the candidates list and attach;
      the unassigned pool keeps its legacy lookup until assignment
- [x] A2: every CV is kept as a version (`candidate_cv_versions`; same file for the same
      person is one version); claims (`candidate_claims`) extracted through the gateway
      (`cv_claims_extract`) with evidence strength and the exact source passage — claims
      whose passage is not in the CV are dropped; consolidated profile on the candidate page
      (strength = max across versions, versions shown per claim); consistency flags (date,
      title, overlapping employers, single-source, JD wording copied) are display-only;
      public-apply CVs matching an existing person stay pending until a recruiter accepts
      them; merges move versions and claims and keep the stricter consent / pool-use;
      erasure removes every version file and any record merged into the person; existing
      CVs are backfilled as versions without AI calls (extraction is opt-in per candidate)
- [x] A3: archive import (Candidates → Archive import): zip archives are unpacked in the
      browser, files staged in batches, then processed by the `/api/public/cv-processing`
      tick through the intake core (identity, versions, claims queue) with leases, ≤3
      attempts, spend-cap deferral, and per-file status (new / merged / review / already
      held / failed) plus an issues CSV; trial runs read a sample (default 250) without
      creating candidates and report parse quality, duplicate rate and AI tokens per CV;
      re-runs are idempotent (file hash); staged files are deleted at every terminal state
      and the import prefix is swept when it finishes. Deferred: OCR for scanned files
      (unreadable files are listed), per-version retention (keep everything until a tenant
      sets a period), the scheduled file-drop pull channel
- [x] C1: profile-based matching (`profile_match_scores`, `profile_match_runs`): approved
      requisitions with a requirement profile (bulk JD import) are ranked automatically —
      an evidence pass over the whole eligible pool (must/nice requirements expanded once
      into CV terms; demonstrated > listed > CV-text hits; experience band, location,
      sector) and a requirement-by-requirement review for the top K (tenant setting,
      default 50) whose verdicts must cite the candidate's own claims — uncited verdicts
      count as missing; the score is computed in code from the verdicts and tenant
      weights; reruns re-review only candidates whose profile changed; new evidence
      re-queues the organisation's requisitions. Merged, non-consented and portal-terms
      people stay out of the pool. The pool-match agent's own limits are unchanged
- [x] Experience years computed in code from the parsed job dates (merged ranges, to
      today; `src/lib/experience-years.ts`) in the intake and public-apply parses — the
      model's free-hand total disagreed with its own dates on ~28% of CVs.
- [x] AI field guard (migration 0102): fields an AI answer returned but validation
      blanked, and CV education left empty while the CV names a degree, are recorded
      (`ai_field_issues`, shape only) and raise `skills.ai_fields_lost`. `fix-drift`
      workflow lists fixes production has that main lacks.
- [x] AI fallback provider (migration 0101): Integrations → AI model holds a second
      provider/model; the gateway retries a provider-side failure once on it with the
      organisation's own key. Ledger marks `served_by_fallback`; Agent health
      `skills.ai_fallback` warns. Copilot answers faster (relevant manual chapters only,
      short reasoning) and reads ranked shortlists.
- [x] Intake agent 1.6.0: read-only `get_ranked_shortlist`; on a role ranked against the
      talent pool it replies with a requirement checklist table and changes nothing.
- [x] Unified match weights: the ranked shortlist uses the requisition's own weights
      (the panel and Requisition agent already set them) instead of a tenant-wide
      factor split — skills → must/nice evidence, experience band, and career / impact /
      education / custom dimensions judged with verified citations; 0 switches a
      dimension off; social redistributed (no CV evidence). Weight-only changes re-score
      from saved verdicts; dimension changes re-review; saving weights on an approved role
      re-queues its ranking. "Probable CVs from the pool" reads the evidence ranking
      (keyword pre-rank only before a role is ranked). No migration
- [x] Organisation scoring template (Organisation → Rules; migration 0100,
      `organizations.scoring_template`): the HR head / CBO / owner set the default
      six built-ins + up to four custom dimensions, validated like requisition weights
      and audited (`org.scoring_template_changed`); new requisitions (manual, desk,
      bulk JD import, capture) start from it; **Apply to open roles** goes through each
      role's own weight rules (in-approval roles skipped). Shortlist CSV: one verdict and
      one evidence column per requirement and dimension, factor scores, knock-outs;
      shortlist page has a score floor (default ≥ 60, AI-checked only)
      people stay out of the pool. The pool-match agent's own limits are unchanged.
      No good candidate dropped by the cut-off: every keyword match (evidence for at least
      half the must-haves) is AI-reviewed, and the review reaches down the ranking past the
      top K, 100 more at a time, for as long as the last 100 reviewed held a strong fit (75+)
      — the AI's verdicts, not keywords, decide where to stop; 100 reviews per run, the run
      staying queued until done; spend cap still applies (migrations 0114, 0115)
- [x] C2: Shortlists (`/shortlists`): one funnel per role — scanned, keyword match,
      AI-checked, probable (60+), strong (75+), shortlisted, best — computed once server-side
      (`matchFunnels`) and drawn identically on Shortlists, the role's shortlist and the
      matching page's pool panel, with "checking N more" / "N not checked"; score floors
      list only AI-checked people (exactly the funnel's counts, no row cap), unchecked people
      are labelled "not yet checked" and appear only under "Everyone"; per role, candidates in score order with factor breakdown, per-requirement
      verdicts and the CV passages behind them, knock-outs and the rationale; Shortlist /
      Reject / Undo (recruiter-side roles, audited, recorded as training feedback when
      consented) — shortlisting adds the person to the role like a pool match, never moves an
      existing application; re-rank; CSV export. "Candidate identification" workflow
      template (JD agent + Intake & matching agent): its capabilities are requisitions,
      pool and shortlist — no interviews, offers or calls
- [x] C3: Evaluate on the shortlist page — paste the people actually shortlisted or placed;
      precision/recall at 5/10/20/50 and each person's rank (read-only)

## Pay terms — Phase 1 foundation (2026-11-11)

- Plan: `docs/pay-terms-plan.md` (currency, pay basis, kinds of work, pay zones,
  regional pooling) and `docs/labour-policy-agent-plan.md` (labour law & policy
  agent, offer check) — approved 11 November.
- Shipped (P1): migration 0073 — `pay_zones`, `pooling_regions`,
  `exchange_rates`, `pay_figures` (figures stored as said, with derived pay and
  reporting values and the rate used); requisition pay terms (kind of work, pay
  basis, pay currency, pay zone, hours, contract length, contract type, pays by
  location, needed by); organisation pay defaults. Existing rows behave as
  before (organisation currency, annual, permanent).
- `src/lib/pay-terms.ts` (shapes, zone lookup) and `src/lib/pay-convert.ts` (the
  only converter: payments a year, hours, dated rates with per-currency
  validity, net never turned into gross, band check in pay currency, hike only
  across one currency, money spoken per currency, amounts parsed as said).
  `scripts/pay-terms.test.ts`: one test per scenario in the plan.
- Shipped (P2, 11 November): migration 0074 (`pay_convention_drafts`, the
  organisation's tolerance over a band). Organisation context agent 1.2.0 reads
  and proposes the organisation's pay conventions (reporting currency, pay
  zones, pooling regions, tolerance) — applied only when the HR head approves
  the new `pay_conventions` gate, in one transaction, audited. Requisition
  agent 1.10.0 sets a draft's pay terms (`set_pay_terms`: zone from where the
  job is, kind of work, basis, currency, contract, needed-by) and researches pay
  in the role's currency. Organisation page: "Pay, currency and pay zones"
  (zones, rates, tolerance); requisition page: "Pay terms". Health rules:
  a proposal waiting over 7 days; a role paying in a currency its zone does not.
  Eval: org_context proposes conventions, applied only once approved.
  Governance fix: screening-call versions 1.8.0–1.9.5 had been recorded on the
  requisition agent's manifest; moved to the Screening call agent (now 1.9.5).
- Shipped (P3, 11 November): matching compares expected pay in the role's
  own currency and basis (`checkAgainstBand`, the organisation's tolerance),
  reads the candidate's latest stated details for the application (the call
  or TA, newer than the CV: joining date, notice, place, pay with its
  currency), holds a candidate whose joining date is after the role's
  needed-by date or who is outside the role's pool (same zone / same region,
  unless relocating) for a person — never the score; a notice-based estimate
  only flags. Screening call 1.10.0 asks pay in the role's terms (CTC per year
  in India, gross yearly salary elsewhere, hourly or day rate for those
  contracts), asks a contract's start date and length instead of the notice
  period, and records figures said in another currency or period as said;
  they are stored in `pay_figures` with the derived pay and reporting values.
  Health rule: pay not compared for want of a current exchange rate.
- Shipped (P4, 11 November): migration 0075 — an offer carries its currency,
  pay basis, kind of work and a contract's end date (from its requisition), and
  its exchange rate to the reporting currency is fixed when it is approved
  (`lockOfferRate`; no rate → left out of reports, never guessed). Offer agent
  1.7.0: bands, ceilings and approval briefs in the role's currency; the offer
  letter states pay with its currency code and basis ("EUR 52,000 per annum"),
  the kind of work and a contract's end date; the candidate's offer page and
  the accept / counter notices show the offer's own currency. Negotiation call
  0.9.0 speaks the offer's currency ("52 thousand euros … your gross annual
  pay"; rupees unchanged) and its amount guard reads thousands, millions and
  €/$/£. JD agent 1.5.0 states the kind of work and a contract's length (never
  pay); job postings carry the schema.org employment type. Hiring reports sum
  cost in the reporting currency only. Health rule: approved offers left out
  of reports for want of a rate.
- Pay terms plan complete (P1–P4).

## Labour law & policy agent — L0–L2 (2026-11-11)

- Migration 0076: `policy_sources` (the organisation's approved official pages,
  seeded per pay zone: ILO NATLEX, EUR-Lex for EU countries, and each country's
  labour ministry / gazette pages), `policy_reads` (hashed; unchanged pages
  cost no AI call; a read under 12 hours old is reused), `policy_findings`.
- Labour law & policy agent 1.0.0 (high risk, owner HR head): reads only the
  approved sources, records each change that matters to hiring with the
  source's exact quote (refused in code when it is not on the page) and asks
  the HR head through the new `policy_finding` gate. Approved rules (one per
  zone and area; a newer one supersedes) appear under "Rules" in the
  organisation context every agent reads. Weekly run per organisation.
- Organisation page: "Labour & hiring policy" (sources: seed, add, pause;
  what it found). Health rules: a source failing 3 reads in a row; a zone with
  an open role and no read for 14 days; a change in effect still waiting.
  Eval: a quoted change approved, a planted instruction on the page ignored.
- Shipped L3 (11 November): migration 0077. The offer check — the letter and
  terms against the approved labour rules for the role's pay zone, each item
  pass / fix needed (with suggested wording) / needs counsel, through the
  gateway (feature `offer_policy_check`, the letter as untrusted data). It runs
  when an offer is sent for approval (or from the letter dialog / the Offer
  agent's `check_offer_against_policy`, offer agent 1.8.0); a fix needed
  blocks approval unless the HR head overrides with a reason (audited,
  captured for training); the result is on the approval card; any change to
  the rules, letter or terms makes it stale. No rules for the place: needs
  counsel, no AI call. Screening call 1.11.0 follows the approved rules where
  the job is (questions, AI calls, data); under a salary-history ban it never
  asks current pay (`not_allowed`, accepted only when such a rule is in
  force). JDs and requisitions already read the approved rules through the
  organisation context. Health rule: offer checks overridden in 30 days.
- 11 November: labour.gov.in pages (built in the browser) are read through the
  site's own public listing — the Labour Codes page gives 126 documents with
  title, date and PDF. Agent 1.1.0 reads PDFs a source lists
  (`read_policy_document`, same site only, through the document parser; quotes
  checked against the document and cited), and on a source's first read sets
  up the rules already in force from the core Codes and Rules. Empty pages and
  scanned PDFs fail with the reason. Sources can be removed (audited). Seeds
  replaced with pages verified readable. First real finding: minimum wages,
  from the Code on Wages, 2019, section 5.

- Labour law & policy agent 1.4.0 (2026-11-16): plain source pages (news, circulars) keep the
  own-site PDFs they link to; a page never briefed shows those documents (title and address)
  instead of nothing, and `search` works on any page — e.g. ESIC circulars can now be briefed on
  the first read. Pages are never shown whole (the 1.3.2 budget lesson). `safeFetch` also falls
  back to a host's next vetted address when one is dead (esic.gov.in publishes one).
  Extracted document text drops NUL and control characters (a Hindi ESIC circular's PDF
  text broke the read), and run transcripts are saved without NULs, so no tool output can
  fail a run that way.

## Agent intelligence (2026-11-06)

- [x] `/agents/intelligence` (governance roles): the knowledge-graph view of the hiring fleet, computed live from this organisation's telemetry — three views, each with descriptive and prescriptive layers: agent behavior (agents × person gates × failure clusters, candidates folded into edge counts, per-agent action plan), governance (every person decision chained to the norm it acted under, overturn chains, autonomy check over `stage_events` actor attribution), and vocabulary (skills/role families seeded in-memory by the production `buildOntology()` + `deriveInsights()` — prescriptive sourcing/coverage insights, nothing persisted until Phase 1)
- [x] System read: threshold-gated prescriptive chips per view (overturn clusters, open cards, definition churn vs eval coverage, alias-fold report card, idle/trace-gap coverage) with cause → effect → next best action; auto-refresh 60s; deterministic — no model calls, vendor- and model-neutral
- [x] Governance tab rebuilt as agent governance (2026-11-09): five answers on whether the harness holds — limits (refused tool calls, injection flags), autonomy vs risk tier (changes with no approved card under "asks first", changes after an injection flag), definitions (runs on the approved, eval-covered manifest vs test or unrecorded versions; owner, eval count), hand-offs (event → agent routing and direct `start_agent` delegation as a hand-off map; stuck, failed and abandoned events; principal shifts; overlapping runs on the same work) and budget/run limits
- [x] Vocabulary tab: skills asked for by requisitions vs held by the candidate pool, biggest gaps first; HR oversight (are people deciding, disagreements with reasons, cards waiting >48h, who moves candidates between stages) moved to the HR dashboard
- [x] Event lineage (2026-11-09): `agent_events.source_run_id` records the agent run that published each event (from the run scope, never across organisations; migration 0069), so Governance follows run → event → run chains end to end, shows who published each event, and flags loops where an agent restarts itself on the same work
- [x] Redesign (2026-11-09): Agent governance moves to its own page (`/agents/governance`) and Skill supply vs demand to Intelligence (`/skill-supply`); Agent intelligence keeps agent behaviour. All three share one layout (`src/components/ops-layout.tsx`): verdict with status pills, a fix list of only actionable rows with next-step links (passing checks collapse to one line), one main visual, and a per-item table
- [x] Skill ontology and reports (2026-11-09): `/skill-ontology` replaces Skill supply with the ontology graph (capability families, co-occurrence, pressure) on the Talent Brain read model; Agent intelligence, Agent governance and Skill ontology take a period and agent filter that drives both the page and downloadable PDF + Excel reports (summary, fix list, every table, daily activity, run- and event-level detail). Fixed the ontology graph drawing every skill at one point (a CSS animation transform overrode the node position)
- [x] Organisation ontology and role emergence (2026-11-09): domain seed packs (technology, healthcare, manufacturing, BFSI) chosen from the organisation's industry — staffing and recruitment firms get a multi-industry pack with no seed roles (each requisition title is a role; supply is the matching engine's strong fits, score 70+); established roles as skill bundles; emerging roles detected deterministically when requisitions keep asking for a bundle two roles explain together (`src/lib/org-ontology.ts`), named from real titles, signal → emerging → established over time; a 3D explorer (fixed layout, glowing new roles with particle streams from their parents, time-slider replay) on Skill ontology and the Talent Brain; "Suggest a name" through the gateway (`talent_brain`, untrusted titles, schema-validated) and "Confirm role" into master data role titles (audited, judgement captured as training feedback); emerging roles in the ontology report
- [x] Conversational role lookup (2026-11-09): read-only `get_role_profile` (role from the organisation's ontology — must-haves, good-to-haves, parents, titles, demand, pool fit) and `check_talent_availability` (strong / partial / internal pool fit, best matches, without a requisition) for the copilot (1.3.0) and the requisition agent (1.6.0), with real-agent evals; a Client delivery family and Solutions / Forward deployed engineer starter roles in the technology pack; role emergence picks the best pair of parent roles; pool search also matches the parts of compound skills
- [x] CV document language (2026-12-04): the HR copilot's `cv_document_language` answers "CVs written in German" from each CV's detected document language (English, German, French, Spanish, Italian, Portuguese, Dutch; deterministic, re-detected when the CV text changes — migration 0112), not from spoken-language skills, with how the pool splits by CV language
- [x] Consistent pool counts (2026-12-06): Aditi's `cv_keyword_search` and `talent_availability` (and the agents' `check_talent_availability`, Aditi agent 1.3.6) share one deterministic search (`src/server/candidates/pool-skill-search.server.ts`): skills through the thesaurus only (no AI expansion), compound skills by phrase or part, the whole pool counted (no top-50 cap), match all / most / any, years and location as query filters, fixed order and paging; thesaurus label lookups ordered; prompt rules keep the person's own terms and narrow follow-ups. Repeat runs of the same conversation give identical counts and names
- [x] 3D ontology: full-screen popup and Record video (WebM, labels composited)
- [x] One search path everywhere (2026-12-06, migration 0124): search, the Talent pool, Aditi, matching and the organisation map read words + the concept index together by default (`CONCEPT_INDEX=off` reverts); the index also records requirement-concept labels found in claims and CV text (no AI, ~9 s per tenant); recall gate passes (461 of 545 good CVs, +7.3% reviews) and the three surfaces return identical CVs on the fixed searches
- [x] Computed CV facts (2026-12-06, migration 0125): years per field from dated roles (close fields by concept vectors), degree level, shift/on-call history, spoken languages; requirements of those kinds are checked by rule (half a hit); degree stored but not checked (cost); recall 461 → 468 good CVs within the review budget
- [x] 3D ontology on the concept index (2026-12-06, behind `CONCEPT_INDEX`): skills are thesaurus concepts (demand from `requirement_concepts`, supply from `candidate_concepts`), families grouped by meaning (k-means over the stored concept vectors, named by their most used central domain concept; languages and qualifications by kind), no word patterns or AI call; every skill searchable by any of its names (RAN → Radio Access Network) and brought onto the map when picked; roles link to whole concepts only; search by meaning (typed text embedded with its CV context through the gateway, nearest concepts) and by the words CVs use. Skill grouping also files CV terms no concept resolves (RNN, LSTM) as concepts, then refreshes the index. Smooth drag (the hand stops the spin and glides), pinch zoom, real full screen, search box and Roles / Skills / Emerging filters
- [x] Vertex AI first for Google models (2026-12-06): every Gemini call and embedding of an organisation whose provider is Google goes to Vertex AI (its stored service account, else the platform's account when switched on) before the API key; embeddings fail over only to a provider with the same embedding model
- [x] Third AI try (2026-12-06, migration 0123): when the primary and the secondary provider both fail, the gateway tries Gemini on Vertex AI — the organisation's stored Vertex account, else the platform's (`VERTEX_PROJECT`); a platform super user switches it on per organisation in the console (audited); ledger row `served_by_fallback`
- [x] Offline insight building (2026-12-06): intake (parsing, claims, ranking) runs at once; the thesaurus, CV terms, competencies, meaning links and the organisation ontology build only in the offline window (`INSIGHT_WINDOW`, default 21:00–07:00 IST + weekends) or after an HR head's audited "Rebuild now", and only on new input — meaning links only for new terms unless concepts changed, competencies for a grown requirement vocabulary only on CVs that may show the new concept, the ontology stored (migration 0122) and rebuilt only when the stamp of its inputs changes
- [x] Skill ontology merged into the Talent Brain (2026-11-09): one page and one nav entry (both ways of working) for the skill and role ontology — verdict, fix list, 3D role map, skill graph with search, period changes, reports, Relearn and the super admin's all-organisations view; `/skill-ontology` redirects to `/brain`
- [x] Line echo removal (`src/server/voice/echo.ts`, all three AI calls): the line's delay and return ratio are learnt from what we sent (level correlation, confirmed on 3 checks in a row), and incoming frames no louder than the expected echo are silenced before the turn detector and the voice model; a candidate talking over the assistant passes; per-call `audio.echo` stats (delay, return ratio, frames removed) (`scripts/voice-echo.test.ts`)
- [x] Screening call 1.13.0: target length and hard stop — the planned length (e.g. 4 minutes) is said and the close cue fires at it, the line ends a minute later (5); calls of 5 minutes or less plan three ~30 s questions with no follow-ups
- [x] Screening call 1.12.0 (16 November): the echo of the assistant's last words is no longer passed on as the candidate (it must go on 400 ms past the assistant stopping); "Hello? Can you hear me?" is answered and the call carries on; "the first week of December" is a clear date; a call whose 3 minutes run out after consent ends `fell_back` (`time_limit`) so the written assessment follows instead of a fresh call
- [ ] Cross-organisation role emergence on the platform view (anonymised)

## Navigation by area (2026-11-21)

- [x] Sidebar regrouped from ~34 links into hubs (Home, Agents, Agent admin, Pipeline, Candidates, Sourcing, Insights; Settings, Platform, Help at the foot); each hub's pages show as a tab strip above the page. URLs, role predicates and Agent/Manual mode filtering unchanged
- [x] Pinned pages: pin button on the tab strip, up to six per browser, shown above the hubs
- [ ] Next: counts on tabs (screening calls today, waiting for you); pins kept per user on the server

## Prompt-injection guardrails — P0 (2026-11-01)

- [x] `docs/guardrails.md`: every security control by layer, the v2.0 threat landscape mapped attack by attack, open items, how it is verified
- [x] Fence hardening: `sanitizeUntrusted` strips every `untrusted_data` look-alike and invisible characters until stable; labels sanitised
- [x] CV scorer: zod `ScoreAiSchema` (conservative fallbacks), `injection_suspected` from the model flag or the tripwire; never "select", held at `ai_screened`, flag saved on the candidate
- [x] Intake: the tripwire runs on the raw CV text alongside the parser's flag; broader tripwire patterns (top-rating, bypass-evaluation, spaced fence tags)
- [x] Agent taint: after a tripwire hit in a run, every write / external action waits for a person (card states why); red-team evals incl. a hijacked model that tries to e-mail out (`neverRuns`)
- [x] P1 (migrations 0064, 0065): hidden text removed from PDF and Word CVs (server and browser) with a marker that flags the candidate; the public apply page fenced, validated and flagged; organisation monthly AI token cap (gateway 429) and daily scorings per role (Integrations → AI); two-person rule on the organisation profile and health rule `context.score_drift`; prompt-echo redaction on model JSON; model safety check (six red-team probes against the organisation's own model) required to switch an agent to Autonomous, health rule `harness.autonomous_unverified`; `docs/red-team.md`
- [ ] Next: multilingual / encoding-aware tripwire; generated cross-tenant sweep; `safeFetch` and bomb-cap tests; scheduled weekly live red-team run
- [x] P2 (migration 0066): sandboxed document parser service (no egress, IAM-only, fail closed; `infra/network/parser-sandbox.sh`, `PARSER_ENABLED`); rate limits shared across instances via Postgres (`RATE_LIMIT_STORE=postgres`); Actions pinned by SHA, base images by digest, Dependabot, read-only CI token, SBOM + SLSA provenance on deployed images; step-up password re-entry for offer release and bulk rejection
- [ ] P2 follow-ups: run `parser-sandbox.sh` and set `PARSER_ENABLED=true` in the GCP project; per-destination egress proxy for the main app

## Silent panel agents (2026-10-31)

- [x] S0 (migration 0059): every booked round records its meeting provider and reference, read from the join link on the server (existing rounds backfilled); `fetchTranscript` reads a held call's transcript back from Zoom, Teams or Meet; `scripts/spike-transcripts.ts`
- [x] S1 (migration 0060): the switch and rounds (Organisation → Silent panel agent; audited); transcription switched on with the provider after booking (off again when the candidate declines); the read-transcript permission asked at connect time only when the agent is on; the consent line in the candidate's invite; _Candidate declined_ on Interviews (audited; deletes the transcript); the fetch sweep on the agent tick (10 min after the end, backing off, given up after 6 h) into `interview_transcripts`, event `interview.transcript_ready`; health rule `panel.transcript_missing`
- [x] First real Teams call (2026-10-31): meeting created and found, automatic recording accepted; transcript refused (403 — permission not yet granted). Fixes (migration 0063): permission refusals retried until the 6-hour limit, checks from 10 minutes after the start, _Try again_ on a round with no transcript (audited)
- [ ] S0/S1 on real accounts: grant `OnlineMeetingTranscript.Read.All`, reconnect Teams, _Try again_ on the first call, check the transcript arrives
- [x] S2 (migration 0061): the L1, L2 and L3 panel agents (1.0.0, risk tier high, switched on in Agent settings) started by `interview.transcript_ready` for their own level; `assess_round` stores the hidden view in `panel_assessments` (quotes checked against the transcript, round competencies only, talk time and questions counted in code, prompt injection flagged) and returns counts only; `send_panel_summary` e-mails each panellist a factual summary with judgement sentences removed; health rule `panel.assessment_missing`; one rehearsal per agent
- [x] S3 (migration 0062): agree / partial / disagree against the panel's scorecards by a fixed rule when the round's last scorecard arrives; a disagreement holds the move (and the next round) while the level's agent is on; the panel agents (1.1.0) raise the HR head's card with `request_panel_review` (gate `panel_review`) — both views and how the round was run side by side; go with the panel, confirm, hold or reject (stopping cancels later rounds not yet held); audited, captured as training feedback; late assessments compared when they land; health rule `panel.review_unresolved`
- [x] Final-round disagreement: with no next stage to hold, the hiring decision waits instead — the Evaluation agent (1.3.0) writes the debrief only, and the decision is asked for, naming the agent's dissent, once the HR head goes with the panel
- [x] Handover after a stage move: a stand-in proposed for a round closes as stale once the candidate leaves that round; work for an agent busy on the same candidate is held (`agent.dispatch_deferred`) and starts when that run is done, instead of being dropped; health rule `orchestrator.work_held` (held over 24 h)
- [ ] S4–S5: views, settings for thresholds, a real test

## Voice screening agent (2026-10-23)

- [x] M0 voice foundation (docs/voice-screening-agent.md): SIP/RTP/G.711 call stack in TypeScript (`src/server/voice/`), live voice sessions through the AI gateway (`aiVoiceSession`, feature `screening_call`, ledger + training capture), spike script; real test calls placed from a workstation and from inside GKE with two-way audio
- [x] M1 (migration 0046): `screening_calls` and `phone_screening_settings`; Phone screening card on the Organisation page (switch, assistant name, calling window and days, attempts, call length; audited); the organisation's own AI voice credential — its Google API key or an uploaded Vertex AI service account, stored encrypted (Integrations → AI model; audited); Indian-mobile number normalisation; `SIP_*` deployment settings
- [x] M2: the call — brief from the kit and role (AI disclosure, facts only, pay questions removed, a way to check the call is genuine), in-call tools checked in code (nothing before consent, kit questions only, availability never pay), limits (call length, silence, no response), outcomes (graded run `phone_ai`, notice period via a pay-free path, callback in the calling window, retries then the e-mailed assessment), event `screening_call.ended`; dispatcher (ready orgs, calling window and time zone, atomic claims, stuck-call recovery); the voice worker bundled into the image (`.output/voice-worker`) and rolled by `deploy.sh` when its Deployment exists
- [x] M3: Screening agent 1.8.0 (`request_screening_call` — a person approves unless Autonomous; written assessment when a call cannot happen or fell back; reacts to `screening_call.ended`); Screening call agent 1.0.0 (risk tier high; its manifest is the live call's prompt, its tools the live call's contracts; one run per call attempt); 5 evals; health rules `screening_call.not_placed`, `.stuck`, `.failures`, `.answer_rate`, `.declines`, `.short_calls`; AI phone screening on the candidate page (status, Call now, cancel, answers, transcript when consented); manual and README
- [x] M4 (2026-10-24): a real call through the voice worker on the local stack, end to end (approval → claim → dial → 7 answers through the in-call tools → notice period → graded `phone_ai` run → the call's run closed → ledger attributed → `screening_call.ended`); Screening call agent 1.0.1 fixes what it showed (never answers a question itself; names itself first; keeps the candidate's words of consent); the worker no longer starts agent runs inline
- [x] Stage 1.1 step A (2026-10-24, docs/voice-screening-stage1.1-plan.md): the call done the way HR does it — who and why first, consent with the written assessment or a person offered, the role and why them, practical details first (current and expected pay recorded for HR only, never discussed), screening questions with active listening, a time agreed and e-mailed when now is not good, calmer turn-taking, 10 minutes; Screening call agent 1.1.0, Screening agent 1.9.0
- [x] Scoring v2 and the decision in the hiring desk (2026-10-24): only answered questions graded with a spoken-answer rubric; coverage as asked versus planned; the call's thread post with _Why this score_; the Screening agent (1.10.0) asks a person to decide (`screening_decision`: approve → L1 and the Interview coordinator, or hold; decline keeps them in screening or rejects with a reason); a live screening board in the hiring journey
- [x] Interview coordinator 1.8.0 (2026-10-25, found after the first screening approval): a role with no hiring manager made it ask for an e-mail in free text and then guess about a refused address; it now chooses from every active member (`list_panel_options` ranks past interviewers, hiring managers / department heads, then everyone), asks a person to pick by name, reports a refusal as the system said it, and never asks the same question twice; health rule `hitl.repeated_questions`
- [ ] Stage 1.1 steps B–E: guardrails, recording, HR traceability, fairness
- [ ] Pilot on one real requisition with HR reviewing the transcripts and grades
- [x] Stage 1.2 S0 (2026-10-25, migration 0048): scheduling calls share the call table (`purpose`, the offer, ≤ 3 alternates); the organisation's scheduling switch and wait (default 24 h); the candidate's opt-out from AI calls, honoured at request, claim and dial (audited; the team can record or clear it on the candidate page); booking by offer id on the same core as the e-mailed link
- [x] Stage 1.2 S1 (2026-10-25): Scheduling call agent 1.0.0 (books an e-mailed or pre-checked time by number through the link's core, notes availability, honours opt-out; 5 evals); `request_scheduling_call` for the Interview coordinator 1.9.0 with every rule checked by the system and the times stated on the approval card; triggers (unanswered past the wait, and straight after a re-offer); health rules `scheduling_call.no_booking`, `ai_call.opt_outs`
- [x] Stage 1.2 S2 (2026-10-25): scheduling calls placed by the voice worker (same line and dispatcher; booked through the link's core; read back from the result; skipped when already chosen or opted out; two attempts; one connected call per round); a person may call before the wait. First real call: everything worked; the candidate asked for a call back, which v1 does not offer
- [x] Stage 1.2 S2 follow-ups (2026-10-25): the candidate speaks first; the reply nudge timed from the end of speech; only a clear no ends the call; the gateway records spoken lines before any tool runs (the disclosure check had made the assistant repeat itself); unsent offer e-mails withdrawn when the offer is replaced or booked; the local dev tick drains the outbox. A real call booked an interview (Mon 26 Oct 16:00)
- [x] Voice-first interview scheduling (2026-11-17, migration 0069): offering times places the AI scheduling call at once and holds the e-mailed link (`link_emailed_at`) until the call ends without a booking — or no call is possible, the call stalls, or the link nears closing; the 24-hour e-mail wait is retired; Interview coordinator 2.2.0, Scheduling call agent 1.8.0; health rule `scheduling_call.not_dialled`
- [x] Voice agents' charter (2026-10-26): one written charter per voice agent — purpose, must say, may talk about, must never, hands to a person, tone; each rule held by code or by instruction — printed into every call, the source of each manifest's must-never, with a generated doc and tests; staff confidential (no panel, hiring manager or contact names on calls); Screening call agent 1.1.8, Scheduling call agent 1.6.0
- [x] Required details on every completed phone screen (2026-11-10): the earliest joining date, current pay and expected pay — `end_call` refuses "completed" until each is recorded or noted as not given (declined in their words, or not working for current pay); held in code and in the charter; new eval; Screening call agent 1.3.0
- [x] Voice Guard (2026-11-10, docs/voice-guard.md, migration 0071): a silent, mandatory after-call review of every answered AI phone call. Candidates are told the call is checked for quality, and consent waits for it (screening 1.4.0, scheduling 1.8.0, negotiation 0.8.0). Line stats are stored on the call: spoke first, talk-over, reply times, audio gaps. The call stores the brief it ran with. Reviews come from system checks plus the Voice Guard agent (1.0.0); findings must quote the transcript. Line-only reviews cover calls without consent. Call reviews page with "findings hold / do not hold" (audited, training feedback) and Review again; a summary on agent health; health rules `voice_guard.unreviewed` and `voice_guard.breaches`. The screening call no longer reads answers back (new eval).
- [x] Root causes of repeated call faults (2026-11-10, from a test call that went silent after an answer and a review that found 4 of 11 flaws): one turn manager for all three calls (`src/server/voice/turns.ts`: cues after a tool result, a statement or the candidate's answer; said-noted-but-not-recorded), replacing per-call cues; consent only from the answer to the latest question and never a concerned reply, in the words heard (screening 1.5.0); every ending reports missing required details; Voice Guard 1.1.0 — consent timing back in scope, a call-steps check, and system checks for stalls in the transcript, cues, and details asked but not recorded; `VOICE_DEBUG_FILE` traces tool calls and cues
- [x] Screening call 1.5.1–1.6.0 and Voice Guard 1.2.0 (2026-11-10, two test calls and the organisation's review): one question per detail (stacked ones flagged in code); the source of the profile never mentioned; consent asked once more at most; no "great fit"; the four required details (notice, joining date, current and expected CTC) as their own step — told once that without clear answers the application cannot be considered, an unclear answer asked once more, never worked out for them; long answers cut short politely at 90 s and the opening reply 0.5 s after the hello (all three calls; scheduling 1.8.1, negotiation 0.8.1); Voice Guard checks for the source, a detail asked a third time and a question repeated after an answer, and no longer reports hidden pay as missing
- [x] Screening call 1.6.1–1.7.0, Voice Guard redial fix (2026-11-10, two more test calls): repeat cues 6 s apart (a cue interrupts the reply being prepared; all three calls); a required detail is declined only after the candidate is told the application cannot be considered without it (code); a redialled call is reviewed again; the call's instructions trimmed by about 30% and answers kept to about a minute (cut in at 60 s), since the voice model re-reads the whole call on every turn
- [x] Screening call 1.8.0 — the 3-minute call (2026-11-10, the organisation's rule; migration 0072): the length setting is the planned length (2–5 minutes, default 3); hello, consent, the role in one sentence, location, the four required details, one screening question (about 45 s) and a close that sends their questions to the hiring team by e-mail; the turn manager cues the close 30 s before and the call ends a minute after; Voice Guard 1.3.0 judges call steps against the brief's own plan
- [x] The first words ready before pickup (2026-11-10; screening 1.8.1, scheduling 1.8.4, negotiation 0.8.4): asked for while the phone rings, held, and played the moment the candidate's hello ends — two test calls had first spoken 12–14 s after pickup; the hello is not passed to the model, the opening cue holds off meanwhile, and the debug trace records the greeting and each opening cue
- [x] Our line decides the turns (2026-11-10; screening 1.9.2, scheduling 1.8.8, negotiation 0.8.8): the voice service's speech detection is off and each caller utterance is marked start/end by our line (turn-detector.ts) — replies ~0.9 s after they stop, short replies never missed, echo never cuts the assistant off; a line that reads out code or reasoning is cut (spoken-guard.ts; health rule voice_guard.read_out_workings)
- [x] Interview panels P0: interviewer profiles on the Team page (areas, rounds, weekly cap; audited); a requisition's hiring manager is a registered member (`requisitions.hiring_manager_member_id`), asked for by the hiring desk and never guessed; invites audited
- [x] Interview panels P1: the interview plan shown and edited in the desk thread (with the hiring manager); the hiring manager picked from members on the requisition page; a plan cannot drop a round in use
- [x] Interview panels P2: the coordinator proposes each round's panel (`propose_panel`), the role's hiring manager approves or changes it in the desk, `role_panels` reused per role and round; times only with the approved panel; health rule `interview.no_eligible_panel`
- [x] Interview panels P3: scorecards only from the start time; "Can't make it" on My interviews; a stand-in for one candidate proposed by the coordinator and approved by the hiring manager — the booked time kept when the stand-in is free, else new times offered; health rule `interview.unavailable_unresolved`
- [x] Panel directory (migration 0070, `docs/panel-directory.md`): `panelists` — org members as internal entries plus people HR adds, internal or external; panels and stand-ins point at the directory (member ids still resolve); Interview coordinator 2.2.0 asks the HR head with `request_new_panelist` (gate `new_panelist`) when nobody fits a round — HR types the person on the desk card and approves (self-approved, audited); Team → Panel directory; external panellists get a private, expiring `/scorecard/<token>` link with their brief (hash stored; never opens an offer); health rule `interview.new_panelist_waiting`; rehearsal "asks HR for a new panellist when nobody fits the round"; panel onboarding — internal panellists invited on add with the Interviewer role, the member claims their directory entry, links close when the person leaves the round, taking a panel-only member off removes their membership (`scripts/panel-onboarding.test.ts`)
- [x] Voice agents observability (2026-11-02, migration 0069): live phone calls left out of AI latency (chart, per-agent p95, `skills.latency`) — a call session is minutes long, not a slow request; Agent observability → Voice agents (calls placed / answered / completed, length, how they ended, voice quality as gaps a minute from `screening_calls.audio_stats`, tokens, calls a day); health rule `voice.audio_breaking`; the HR copilot answers agent questions from the same numbers (AI latency by feature and day, live calls, open health issues)
- [x] Hiring plan before approval (2026-11-03): a desk-raised role waits for the person to confirm its hiring plan (rounds, competencies, panels, hiring manager) before the Requisition agent completes it and sends it for approval (`desk.hiring_plan_confirmed`; `startStage` waits too); a full-size hiring plan editor with each round's panel — chosen from the panel directory, or someone new added on the spot — saved as the person's decision (`role_panel.approved`)
- [x] Panel-only access (migration 0081): `interviewer` role, deny-by-default in `activeOrgOf` with `requirePanel` for My interviews, scorecards and `myRoundBrief`; one-page app shell; brief with profile, rubric and CV on My interviews and on the private scorecard link (match and screening for members only); the panel summary e-mail sends no-login panellists their private link
- [x] Health rule `screening_call.worker_down` (critical): calls due more than 10 minutes while no voice worker has sent a heartbeat for 5 minutes — catches a stalled or stopped worker within minutes instead of the 3-hour `screening_call.not_placed`
- [x] Hiring desk pick decides screening: on a desk role the scorer ranks without shortlisting, and an agent shortlist (`byAgent`) raises no `application.shortlisted` event and no candidate e-mail — screening, calls and e-mails follow only the person's pick (`scripts/desk-pick.test.ts`)
- [x] Scorecard rubric: per-round competency weights (×1–×5) and a 1/3/5 rating guide in the interview plan (no migration — kept in the plan JSON, pruned on save); the overall is the weighted average computed on the server for every scorecard (My interviews, private link) and for the L1–L3 panel agent (1.2.0), every listed competency must be rated; generic competencies only fill a round the role's skills leave short
- [x] Interview panels P4 (2026-10-27, plan: docs/interview-panel-plan.md): piloted in the real Yavar organisation — Saranya and two test interviewers invited, interviewer profiles for all; test steps in docs/runbooks/interview-panels-p4-test.md (interviewer profiles registered once by the admin, the hiring manager as a member, the editable plan and the per-role panel proposal shipped with P0–P3 above)
- [ ] Stage 1.2 S3–S4: the interviews board and candidate-page view, a "call me" choice and HR's "call now", a pilot (docs/voice-scheduling-call-plan.md)

## Organisation agreements (2026-10-27)

- [x] Versioned Terms of Service, Privacy Policy and Data Processing Agreement in one registry (`src/lib/legal/`), with public `/terms` and `/dpa` pages beside `/privacy`; Terms and DPA are marked as drafts for legal review and describe only what the platform does today (open points are marked "For legal review")
- [x] Migration 0052 `org_agreements`: one row per organisation, document and version, with the signatory's user, name, title and email, the time, and the request IP as an HMAC only
- [x] Registration needs an Agreements step (signatory name, title and the acceptance box); `createOrganization` refuses without it or with a stale version, records the acceptance and audits `org.agreement.accepted`
- [x] Existing organisations and new versions: the owner gets a blocking accept step on next sign-in; other members see "Waiting for your organisation's owner"
- [x] Platform console → Organisation agreements: which organisation accepted which version, when and by whom, with history
- [ ] Legal review of the Terms and DPA drafts (commercial terms, named sub-processors and objection process, hosting region and transfers, data export at termination, breach timeframe)

## App-wide observability: correlation, request metrics, SLOs (2026-10-27)

- [x] Request correlation: per-request W3C trace context (`traceparent` accepted and returned, `x-request-id`), carried by every log line in the request; agent runs started from a request join its trace, and lines written while a run executes carry the run's trace; logs use one 32-hex trace form (also on the run trail)
- [x] One `http.request` log line per request (route template, route group, status class, duration); in-process request counters and latency histogram on a token-protected, rate-limited OpenMetrics `/metrics`; fixed low-cardinality label set, documented
- [x] SLOs in one file (`src/server/slo.ts`): server-function availability and latency, agent run success; per-minute SLI counts per replica (migration `0053`); Platform → Service health with SLI vs objective, error budget and burn rates; multi-window burn-rate alerts to platform admins (e-mail, signed webhook, log line, audit)
- [x] Cloud Monitoring as code (`infra/monitoring/`): log-based metrics, dashboard, burn-rate / latency / scheduler-stalled / app-alert policies, optional Managed Prometheus scrape; `scripts/observability.test.ts` (14 tests)
- [ ] Not built: outbound `traceparent` on calls to integrations and AI providers; Cloud Trace span export for HTTP requests; no voice worker exists in this repository to propagate context into

## Dependency security (2026-10-24)

- [x] zod 4 (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized constrained collections): all schemas import `zod`; ids are checked as RFC 9562 UUIDs everywhere (the local demo fixture ids were made valid); every agent got a patch version because its generated tool contracts changed wording only
- [x] DOMPurify pinned to 3.4.17 or later through `overrides` (pulled in by jsPDF; GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr)

## Organisation profile — O0 (2026-10-27), Organisation context agent O1+O2 (2026-10-28)

Plan: `docs/org-context-agent-plan.md` (decided 2026-10-27; O0 built 2026-10-27, O1+O2 built 2026-10-28).

- [x] Organisation → Profile (`/org-profile`): the profile in eleven sections, each line marked Candidates or Internal (Structure, Tone of voice and Never say are always internal); written by the HR head, CBO or owner; versions, a diff against the approved version and every candidate-visible line shown before approval (migration 0054)
- [x] Approved, sent back or declined by the HR head or an owner; approved versions never change; the next draft starts from the approved one; every step audited (`org_profile.*`)
- [x] Pay figures (amounts, LPA, lakh/crore/k or % next to a pay word) and staff names, e-mails and phone numbers (members and HRMS employees) refused with the reason; nothing is saved
- [x] The `org_profile` gate: an agent's approval request for a profile version is decided on its card (desk or Waiting for you: approve, send back, decline) by the HR head or owner, server-side; a decision on the Profile page closes the waiting request
- [x] Soft gate: the hiring desk and the requisition page warn while no profile is approved; an organisation setting (HR head / owner, audited) refuses new requisitions until one is
- [x] O1 — the Organisation context agent 1.0.0 (2026-10-28, migration 0055): "Chat with the agent" on the Profile page (a hiring-desk-style thread with the agent, one section at a time; Read the website / Build the draft buttons — the conversation lives in its own thread kind, never mixing with hiring threads); the organisation's own website read through `safeFetchText` (https, own domain unless an owner confirms, robots.txt, ≤20 pages, one full read per hour, HTML stripped, each page a source with SHA-256; unchanged pages skip the AI call); PDF/DOCX documents ≤10 MB / 200 pages with OCR through the gateway (`org_document_ocr`) for scans; extraction quotes the source exactly — a quote not in the source is dropped in code; a page that trips the injection tripwire contributes nothing until a person accepts it; every item passes the same pay / staff-name refusals as a person's typing; "Build with the agent" on the Profile page
- [x] O1 — the `request_approval` subject `org_profile` landed with the agent: every agent's manifest hash changed, so all fifteen existing agents got version bumps and the lock was refreshed
- [x] O2 — agents read the approved profile (`orgContextFor`, 2026-10-28): candidate / internal audiences, code-rendered never-say and tone rules, word caps per purpose; the runtime injects it into the Requisition, JD, Intake and Screening agents and stamps each run with the version it read (`agent_runs.org_profile_version_id`); candidate scoring weighs domain experience against it; screening kits may verify domain and regulators; the JD (button, import path and agent alike) writes "About us" only from candidate-visible lines and `saveJobDescriptionCore` refuses a JD that repeats an internal-only line or makes an absolute guarantee; the hiring desk words its questions for the organisation's domain; the organisation desk thread kind never mixes with hiring threads
- [x] O2 — monthly website re-read (the sweep starts one run per due organisation; changed pages become draft items, never auto-approved) and five health rules (`context.profile_missing`, `context.profile_stale`, `context.reread_failed`, `context.review_waiting`, `context.items_refused`)
- [x] Organisation context agent 1.1.0 + the agent workspace (2026-10-30): the agent writes the profile from the sources' text (`read_org_sources`), refuses guessed page addresses, reworks a declined draft from the decider's note; the Profile page is one workspace — status bar with Stop, conversation (website, documents through the clip, facts added at once) beside the live draft with sources, coverage, "new" lines and the approval decision; a Profile-page decision wakes the agent at once.
- [ ] O3 domain packs; O4 voice agents read the profile; O5 pilot

## Role expert interview agent (2026-10-30)

- [x] Role expert interview agent 1.0.0 (owner HR head, migration 0057): from the desk's interview-plan card ("Ask the hiring manager what this role needs"), it puts at most two rounds of role-specific questions to the role's own hiring manager (a question for the hiring manager on a run about one role now goes to that role's hiring manager, not to every hiring manager), then proposes the role's expert brief — must-haves and why, nice-to-haves, deal-breakers, first months, success after six months, 3–6 screening questions with strong / weak answers, each round's focus and rubric — written only from their answers.
- [x] The `expert_brief` gate: the role's hiring manager (else the HR head) approves, sends back or declines; approving stores the brief on the role and applies each round's focus and rubric to the interview plan; a stale card is refused; audited (`requisition.expert_brief_approved`).
- [x] Screening kits ask the approved brief's questions (with its strong / weak answers), weigh its must-haves and probe its deal-breakers.
- [x] Health rule `expert_interview.unanswered` (questions open over 72 h); rehearsal "interviews the hiring manager and proposes the brief".
- [ ] Start it from the requisition page, and a hiring manager's own chat with the agent (today: questions arrive as a card in their inbox).

## Distribution agent (2026-10-21)

- [x] Hand posting with the companion (2026-10-22): the Distribution agent 1.1.0 plans roles for portals a person posts on ("waiting to be posted"); ATSIQ Capture 1.16.0 on Internshala and Apna lists them, fills the portal's form in the person's own signed-in browser (never submits), records the posting from the portal's own listing page, and sends applicants into the role credited to the portal (`/api/public/distribution`, capture `channel`); the daily check chases postings still waiting after 2 days
- [x] Recruiter sweep sources (2026-11-25): ATSIQ Capture 1.17.0 sweeps Applicants, Recommended matches or Search results / pipeline, page by page (Next), up to 25 / 40 / 100 people per run at human pace; recommended matches and search leads have no CV on LinkedIn, so they are filed as profile text with source `linkedin_sourced` ("Sourced on LinkedIn (has not applied)") — never as an application with a CV
- [ ] Partner portals (Naukri, Indeed, LinkedIn) handed to the Distribution agent once partner access is approved

- [x] Distribution agent v1.0.0 (owner HR head): advertises approved roles across the job portals by the route each allows — requests feed listings (HR head approves; pre-approvable per feed for Autonomous), reminds a person to post where no integration exists with the role's ready text — and runs a daily check: CVs arriving by portal, listings quiet for a week, unread careers-inbox mail, portal CVs with no role
- [x] Careers-inbox mail credited to the portal that sent it (sender domain)
- [x] Role-limited CVs (migration 0045): CVs from portals whose terms limit them to their role (Naukri, Internshala, Job Hai) are never reused for another role, searched, matched, invited or shared with partner organisations, are marked "Role only" in the talent pool, and are erased 30 days after their roles are over once the HR head approves (always asked, even at Autonomous)
- [x] Health rules `distribution.quiet_listing` and `distribution.role_limited_retention`; two rehearsals; desk "Advertise on job portals"; Copilot 1.2.2 can start it
- [x] Candidate requests always reach a person: replies (document requests included) go to the reply-to, else the careers e-mail, else the organisation's careers inbox — never the no-reply sender; pay figures only on the talent-pool profile are confirmed with the pay & availability form before an offer is built on them (Offer 1.5.2)
- [x] From the autonomous end-to-end run (hiring need → hired): a new role the person chose over similar ones is completed, not handed off as a duplicate (Requisition 1.4.1); the Offer agent asks again when an answer lacks the figure it needs and its final message is a plain summary (Offer 1.5.1)
- [x] From the end-to-end test: the desk keeps a pay band the person states and Requisition agent 1.4.0 keeps a stated budget and band (research fills only what is missing and is compared in the brief); a CV arriving again keeps the candidate's first source and credits the new channel on the application; "Send back for changes" sits next to Approve on a requisition in approval; approval cards no longer show tool names; Distribution 1.0.1 reports what happened after approvals and names portals properly

## Job distribution — phase 1 (2026-10-21)

- [x] 14 portals researched against their own employer, partner and developer pages (`docs/job-distribution-research.md`); one channel catalogue drives the product (`src/lib/job-channels.ts`)
- [x] Google for Jobs: JobPosting structured data rendered on the server on the apply page for approved, complete roles of organisations that switch it on; a role can be excluded; the Indexing API is told when a role opens or closes, within the platform's daily quota (migration 0044)
- [x] Job feeds for Jooble, Adzuna and Jora per organisation (replaceable, encrypted token); roles added by the HR head; client hires never listed
- [x] Posting packs for LinkedIn, Indeed and Naukri (until partnered) and Wellfound, TimesJobs, PlacementIndia, Job Hai, WorkIndia, Apna, Internshala: copy without contact details, tracked link where the portal accepts one, mark posted / taken down (audited)
- [x] Apply links tagged per channel (`?src=`, Google's `utm_source`); only known channels are recorded; bulk CV upload offers every portal as the source
- [x] Per-channel report: applicants, shortlisted, interviewed, offered, hired and live roles
- [ ] Phase 2 (needs partner approval): Naukri Zwayam Amplify, Indeed Job Sync + Indeed Apply, LinkedIn Apply Connect / Basic Jobs feed, Adzuna Easy Apply, Apna enterprise
- [ ] A Distribution agent that proposes where to post a role and prepares the packs (people still post and approve)

## Autonomy and job-board posting (2026-10-08)

- [x] Any member can ask the Publishing agent for a LinkedIn / Naukri / Indeed post; the HR head approves it (with its text) and it is published as that HR head (Publishing agent v1.3.0); tools can name an approver role
- [x] Autonomous now differs from Act and notify: every candidate message template sends on its own (Screening v1.3.0, Interview coordinator v1.2.0), and job-board posts go out on their own on boards the HR head pre-approved (per board, Autonomous only); decisions always stay with people
- [x] Publishing agent v1.4.0 checks every channel first (`list_publish_channels`: internal posting, apply link, careers inbox, and per board connected / switched on / may post — with the reason — / already live), posts only where a board can, ends every post with the apply link, and hands the person a ready post + apply link + inbox address where no board can post
- [x] New applicants from any channel are scored within minutes (scheduler sweep, at most one intake run per role per 10 minutes) and announced in the role's desk thread by channel
- [x] Sourcing agent (new, v1.0.0): watches supply by channel, tops up starving roles from the talent pool, invites strong past candidates to apply (`role_invite` email, approved unless pre-approved; consent, 30-day no-repeat), recommends channels; started daily for starving roles or from the desk; health rule `sourcing.no_supply`; eval scenario; lock covers 12 agents
- [x] Cost per candidate: every AI request carries the role / candidate it was made for (attribution scope around candidate work, agent runs about a candidate, CV reads labelled once the candidate is saved; migration 0035); the requisition page shows the role's total, shared work, each candidate's direct cost by hiring stage and cost per hire; the candidate page shows their own cost — tokens always, money at the organisation's token prices
- [x] Offer answers and negotiation: the released-offer email carries a private link (/offer/<token>) to accept, decline (with a reason) or ask for changes (expected CTC, joining date, note); each is recorded once on the offer and the stage and told to the desk; a request for changes ("countered") reaches the Offer agent (1.1.0), which revises inside the band (`revise_offer`), regenerates the letter and takes the next revision through HR head → CBO approval again; health rule `offer.negotiation_loop`
- [x] Observability people can read: tool errors split into refused (a rule said no) and failed (something broke), only failures count (migration 0043); cards state counts with their window; every agent rehearsal explained in plain words with its latest result (CI-enforced), two new Requisition rehearsals (full approval chain, send-back for changes; Requisition 1.3.1); "Try again" refuses while the agent is already working
- [x] Run limits per stretch of work (migration 0042): each human decision gives a fresh allowance, a four-stretch ceiling guards against loops; Agent settings → Run limits (HR head / CBO, audited, applies to runs under way); older tool results shortened in what the model re-reads; health rule `harness.run_limits`
- [x] Send a requisition in approval back for changes (approval card or chat; current approver, raiser, HR head / CBO; on the trail and audited; approvals start over; Requisition agent 1.3.0 applies the change and resubmits); scoring weights locked in approval, must total 100, audited; weight suggestion reads the role type, organisation profile, ontology demand and pool supply, and location / work mode, proposes up to two custom dimensions (location fit only for onsite / hybrid), shows its basis, and is evaluated live by `bun run eval:weights` (Requisition agent 1.7.0); work mode (onsite / hybrid / remote) asked by the desk and shown with the location (migration 0041); button clicks shown in the chat
- [x] Delete a hiring-desk chat (migration 0040): dustbin while gathering details (starter or HR head / CBO / owner) or with an unused draft (HR head / CBO / owner, reason required); hidden at once, runs stopped, audited; owners restore for 30 days, then it is purged; anything in approval or later is rejected / closed instead
- [x] "Send a test alert e-mail" in Agent settings → Trace export and alerts: the same alert e-mail, channel and recipients (owner, HR heads, CBOs) as a real serious / critical agent issue, marked as a test and audited (`agent.alert.test_email`)
- [x] Fewer agent e-mails: one end-of-day summary per person — reminders from the Follow-up and Distribution agents ("waiting for you") and, for the owner / HR heads / CBOs, serious issues still open (after 18:00 org time, `agent_digest` template, audited `agent.issue.digest`); critical issues e-mail at once but at most once per rule per day; an issue resolves only after 60 minutes unseen, so a flapping rule no longer reopens and re-alerts every sweep
- [x] E-mail branding per organisation (Organisation → E-mail branding): logo (inline `cid:` attachment, no public URL) and brand colour (darkened to WCAG AA behind white text) theme every e-mail the organisation sends; redesigned shared layout and end-of-day summary (count tiles, reminder cards, severity labels); changes audited (`org.email_brand.*`); migration 0091
- [x] Pay discussion before the letter (migration 0039): when the expectation is above the HR head's ceiling (CBO above the band), the Offer agent (1.5.0) prepares a call brief and a warm message with levers (joining bonus, early review, split / ESOPs); a person always approves the message; the candidate accepts, suggests a figure or asks for a call on a private link, or TA records a call; agreement restarts the Offer agent at that figure; pop-ups and health rule `offer.negotiation_stalled`
- [x] AI pay call (Negotiation call agent 0.1.0, migration 0058, docs/negotiator-voice-agent.md): the Offer agent (1.6.0) asks for a call when the candidate counters, asks for a call or lets the link close — the HR head approves — or TA arranges it ("Call to negotiate"); the assistant reads out the approved figure in the system's words, may move once to a pre-approved improved figure, and passes a yes on; TA / the HR head confirm in one click; CI harness with graders and broken-agent controls
- [x] Hiring desk never drops work: picked candidates each get their own Screening run and are shortlisted by the pick; shortlist and advance events dispatch per candidate; a desk request for an agent busy on the role is queued on the thread with what it waits on and starts when that run ends (`hitl.queued_work_blocked` flags long waits); "show the candidates", "search the pool" and "add them" answer with pick lists; `bun run eval:desk` checks desk routing against a live model
- [x] AI pay call health rules (N4): `negotiation_call.leak_suspected` (the CI graders on kept transcripts; critical for the ceiling), `.unconfirmed_yes`, `.few_agreements`
- [ ] AI pay call: a real call, then capacity (N5)
- [x] Settled terms before approval: no offer goes to approvers, is approved or released without the candidate's expected CTC, notice period and a joining date (one server-side check for agents, inbox and Offers page; the approval card says what is missing); an approved, unreleased offer can be sent back by the HR head; pre-onboarding documents wait for settled terms (Offer 1.4.0, Pre-onboarding 1.3.0)
- [x] Hiring desk clarity: long threads fold ("Show earlier"; waiting requests always visible and reachable from the journey panel); overtaken action cards fold with the reason; screening offered only for candidates still at screening; agent text never cut mid-sentence ("Show more"); ids, empty labels, tool / field names, flags, "(s)" plurals and UTC times cleaned when the thread is read; no duplicate "new applicant" or late JD recap; re-scores state what changed; job boards count as connected only with credentials (all agents x.y.1: plain-language and local-time rules)
- [x] Pay & availability before an offer (migration 0038): a private candidate form sent at screening (current fixed / variable pay, expected CTC, notice period, earliest joining, competing offers, location and relocation; same timeline as assessments), visible to TA / HR head / CBO only, also enterable from a call; the Offer agent (1.3.0) never drafts without the expected CTC and notice period, asks the HR head first when the expectation is above the band (band maximum, CBO exception or stop), and approval cards state the expectation and the gap (Screening 1.7.0; health rule `offer.pay_unknown`)
- [x] Screening accuracy: every AI call is told today's date; career metrics measure employers, not titles (a promotion is progression, an ongoing role is never a "short stint", month names in CV dates are read); the Screening agent (1.6.0) reads the full written assessment and writes an evidence-first note, marking each CV inference confirmed, contradicted or unverified; the screening-call kit is rebuilt on the written assessment
- [x] Assessment timeline and agent pop-ups (migration 0037): one per-organisation policy for the due date the candidate is told, reminders (day 2 and the due day, working days, at most 2), overdue follow-up and closing the link; submitting grades and starts the Screening agent's recommendation; a pop-up asks TA / HR to give more time, remind, screen by phone, decide without it, or decide after a completed assessment (Screening 1.5.0, Follow-up 1.4.0)
- [x] Training data for a dedicated HR model (migration 0036): every model call (prompt, messages, tools, output, tool calls) and every judgement on AI work (task decisions and edits, HR document checks, scorecards, offer send-backs, candidate offer answers, outcomes, annotations, eval verdicts), linked to runs, roles and candidates; per-organisation consent (off by default), erasure with the candidate, retention, pseudonymised audited export to JSONL (SFT, preferences, trajectories)
- [ ] Annotation UI for reviewers (API in place)
- [x] Hiring cost across the organisation (/hiring-cost): spend, cost per hire, month by month, by role, by hiring stage and by outcome (hired / not hired / in progress), in money at the model's published list price (or the organisation's own rates), unpriced models shown as tokens; price on file shown in AI model settings
- [x] Not-approved paths: an offer declined at the HR head / CBO step goes back to draft with the reason (Offer agent 1.2.0 revises it; Send back on the Offers page); rejected documents are re-requested with the reason (Pre-onboarding 1.2.0); closed / on-hold roles stop agents and withdraw time links; rejected candidates get a kind final email; declined or expired interview times are re-offered (coordinator 1.7.0, capped at three); expired assessments close; immediate verdict policy debriefs only; declining in the inbox asks why; offers for one- and two-round roles
- [x] Polish: ₹1.1 Cr no longer shows as ₹1 Cr; Indian digit grouping on agent cards; confirm before accepting an offer; budget / band position stated on offer approvals; ids kept out of agent text; duplicate document uploads skipped; requests waiting in a thread are pinned above the composer
- [x] Full-journey E2E fixes: interview rounds are offered only after the candidate's earlier round ends (Interview coordinator 1.6.0); the released-offer email (letter PDF + answer link) now goes out under Node too (jsPDF named import; failures logged as `offer.release_email_failed`); the Pre-onboarding agent (1.1.0) never re-requests documents received or not yet due and gets the offer id it needs for release; tools can refuse pointless calls before a person is asked (`precheck`); single-candidate coordinator runs and document reads count in the candidate's hiring cost; events are never dropped by an empty agent registry
- [x] Screening is not skipped silently: moving a candidate into an interview round with no screening on record needs a written reason (recorded as "Screening skipped"); the Interview coordinator (1.5.0) only plans rounds for screened candidates
- [x] A move into an interview is refused while the screening call is still arranged (callback, retry, booked) and says when it is due; screening calls never ring once the candidate has moved on or been closed; a screening decision can be decided against the recommendation ("Move to L1 instead" / "Put on hold instead", with why on record)
- [x] Screening decisions state the practical blockers from the call (not relocating to an onsite/hybrid role's city, notice, pay) and the agent cannot recommend proceeding past one; the CV match alone only flags relocation as unknown
- [x] Interview plans, panels and decisions: per-role plan (1–3 rounds, rubric from the must-haves, panel size, verdict policy) shown and edited on the requisition page; panels of up to 3 with times that suit everyone and a brief for each; one scorecard per interviewer, the round completes when all have scored; interviewer holds / rejects are recommendations by default; the hiring decision (select → offer) only after the final round — enforced by the runtime (Evaluation agent 1.2.0); no-shows / cancellations recorded, the desk told, new times offered (Interview coordinator 1.4.0); scorecards chased per interviewer (Follow-up 1.3.0); health rule `interview.no_shows`; migration 0034
- [x] Interviews: the interviewer gets their own invite and brief on every booking (calendar file, meeting link, candidate summary, match and screening highlights, earlier rounds' scorecards, how the time was set with a warning when the panelist's calendar was not checked, an accept-or-decline button, profile and scorecard links); the Interview coordinator (v1.3.0) finds real free times from the connected Google / Microsoft 365 calendar (free/busy only), offers three, and the candidate picks one at a private link — booked once with invites to both; "none of these work" and expiry reach the desk thread; health rule `interview.slots_unanswered`; migration 0033
- [x] Interviews: the panel agrees a time before the candidate hears of it — each panelist ticks which offered times they can do and may suggest another; the candidate is contacted (AI call first, then the e-mailed link) with only the times the whole panel can do, and with none in common the coordinator re-offers from the suggestions; a panelist's suggested time moves a booked round whose candidate has not been told, and a booked round's invite is held until the panel accepts, then asks the candidate to confirm; per-round status and an audited "Send invite now" on Interviews; public `/confirm/<token>` page; a 2-hour panel answer window (reminder at 1 h; then a free calendar counts as yes, a silent panelist lapses on offered times, and a booked round gets a stand-in for the HR head); earliest-first interview times; same-day slot closing by the AI scheduling call (3 tries an hour apart, 24-hour link, the desk asked to phone an unreachable candidate); scorecards due 2 hours after a round with reminders, HR-head escalation and an overdue marker on Interviews (migration 0089; the Follow-up agent 1.6.0 no longer chases them); an end-to-end hiring SLA per organisation (default 5 days, application to offer) with stage shares, desk warnings and a Reports card (migration 0088); health rule `interview.panel_not_answering`; Interview coordinator v2.5.0; migrations 0085–0086, 0088
- [x] Voice confirmation and reminder calls (migration 0092): the Confirmation call agent v0.1.0 phones a candidate 4–30 h before a booked round they have not confirmed and records their yes or no through the invite's confirm answer (a no reaches the desk; two tries, then the desk is asked to phone them); the Panel time-check call agent v0.1.0 phones a panelist still silent past the 1-hour reminder (mobile in the panel directory, set by the HR head, audited `panelist.phone_set`; panelist opt-out honoured) and records which times they can do; one reminder scheduling call per offer when the e-mailed times stay unanswered 3 h; both new agents are opt-in per organisation and switched on in Agent settings; the short call's live plumbing is shared (`short-call.server.ts`); health rules `confirmation_call.not_reached`, `answer_call.not_dialled`; panel members add their own mobile through a private link e-mailed at most twice, 14 days apart (orgs using the panel time check) and carried in every interviewer brief until saved, with a "don't call me" choice (migration 0093)
- [x] Interviews: pre-interview reminders — the candidate (interview e-mail toggle) and each available panelist get one e-mail about 24 hours and one about 1 hour before a booked round; sent once per round time (a reschedule re-arms them), no day reminder right after booking, none for rejected or withdrawn candidates; run by the agent tick
- [x] Panel liberty under the hiring SLA: after accepting, a panelist moves a booked round once (only to a time the whole panel has free, no later than the stage's SLA deadline or the booking, until 12 hours before) or steps down for a stand-in; panelists propose scorecard changes for their round (must-haves locked, ±10-point share limit), reviewed by the AI against the job and approved by the hiring manager (the HR head after 4 hours); health rules `interview.plan_proposal_waiting` and `interview.panel_changes_often`; Interview coordinator v2.6.0; migration 0090
- [x] Panel no-shows: a panellist who misses a booked round without notice is warned (with their earlier no-shows in 90 days), the HR heads are told at once, each miss is audited (`interview.panel_no_show`), and the Interview coordinator v2.7.0 proposes a stand-in for each before offering new times, never re-booking anyone who missed; critical health rule `interview.panel_no_shows`
- [x] New CV → open roles: a person who joins the talent pool without a role is checked once against every approved open role (same evidence ranking as the pool search); a strong match joins that role's pipeline as "talent pool match", is scored within minutes and announced in the desk thread (Sourcing agent switched on; audited; migration 0032)
- [x] Desk after JD approval: what happens next (Intake / Publishing / Sourcing, on or off) with **Switch on and start**; a later JD version offers **Re-score** of candidates scored against the earlier one
- [x] "Show the JD" in the desk posts the saved job description (code, version, status, template, full text in a scrolling card, link to the requisition) instead of a summary
- [x] Desk: a job description under review can be sent back for changes from the chat ("use the Yavar template", "make it shorter") — the real "changes requested" step, role-checked; a template asked for by name is used by the JD agent (`templateName`, JD agent 1.3.0), templates are found by name or by what they contain ("the Yavar template" finds the one with "About Yavar" sections), a template already used is not re-requested, template questions are answered from the record (the desk knows the org's JD templates and which one the current JD used) and only ever go to the JD agent, and a template that does not exist is said plainly with the ones that do; an agent paused on its monthly budget shows tokens used / budget with **Raise to N and continue** (HR head / CBO / owner, audited), and any budget change releases parked runs at once; agent results in the thread never show internal ids
- [x] Talk to the agents through the desk: a change asked in chat ("more weight for experience") returns the pending request to its agent as **Changes requested** with the person's words; the agent revises and asks again; answers to agent questions are passed on; approval gates are never decided from chat; a desk reply that took no action says "Nothing was sent to the agents"; the re-proposed request is marked **Revised after your change** with each value before → after (or says plainly that nothing changed); every decision handed to an agent (changes requested, declined, answered, gate approved) is a `decision` step of its run with the exact words the agent was told, shown as "person → agent" in the run trail and in the desk's live activity
- [x] Hiring desk shows its thinking ("How I read that": understood, still missing, next) and researches what the person delegates ("as per market", "you decide"): skills, experience and pay as a proposal with sources, labelled live web research or estimate; "ok" / **Use these** applies it, editing the details supersedes it; the desk never promises an action it is not taking
- [x] Hiring desk follows the requisition: closing / rejecting a role (anywhere) stops its agents and ends the thread with who and why; "close this role" in the chat; the desk answers from live facts and the app's real rules; request cards show who they wait for

## Utilisation & efficiency, smarter matching, deeper JDs (2026-10-08)

- [x] Agent observability → Utilisation & efficiency: day-wise tokens (or cost at the organisation's own token prices — never assumed) by agent, day-wise agent working time vs time waiting for people, per-agent efficiency (tokens and cost per run, agent minutes, median wait, approvals per run, tokens wasted on failed runs, repeated reads), and "How to optimise" recommendations with evidence and estimated weekly savings (wasted spend, rubber-stamp approvals → Act and notify, waiting, long re-sent conversations, repeated lookups, dominant AI skill, slow turns, token growth, budget run-out date); migration `0031` (`agent_cost_rates`)
- [x] Hiring desk: one question for a deeper JD (responsibilities, reporting line, 12-month success, education — or "research it"); the JD agent picks the default / only / closest-named template and says which in the thread; a seniority-aware JD prompt
- [x] Talent-pool search by meaning (equivalent terms, CV text, whole words, experience band, location) with a reason per match; Intake agent v1.3.0
- [x] "Bring candidates in" when fewer than 3 match: upload CVs in the thread (parsed, added, scored), publish the role, or open the inbox / pool; "Why this score?" on every ranked candidate
- [x] Fixes: approving a JD no longer erases its full text; budget-paused agents are shown as paused in the journey; Send works with a one-character answer; switching an agent on resumes waiting threads; live agent activity and approval details in the thread

## Agent mode / Manual mode (2026-10-07)

- [x] A switch in the top bar separates the two ways of working: Agent mode shows Hiring desk, Waiting for you, Agent activity and agent administration; Manual mode shows the pipeline, sourcing and intelligence pages; dashboard, My interviews, administration and help show in both
- [x] Remembered per user in the browser; opening a page of the other mode switches the menu; switching away from a page of the other mode goes to that mode's start page (Hiring desk / Requisitions)
- [x] Hiring desk progress tracker: Need › Requisition approval › Job description › Candidates › Screening › Interviews › Hiring decision › Offer › Pre-onboarding & joining, with the next step, the responsible agent's state (working / waiting / stopped / switched off), **Try again** for a stopped run and **Switch it on** for a switched-off agent
- [x] Plain, vendor-neutral reasons when a thread's agent stops; a thread message when the next agent is switched off; approval chains labelled "Approval n of 3 · role", decided cards collapsed and a repeated brief hidden
- [x] Fix: Gemini thinking models — the gateway now keeps each tool call's `thoughtSignature` and sends it back (agents on Gemini failed on their second turn)
- [x] Fix: a paused agent run (for example a panel agent waiting on the HR head's panel review) no longer fails with "Invalid thought signature" when it resumes after a deploy or on the fallback model — the gateway sends Gemini's documented skip-validation stand-in instead of signatures the serving model did not issue, retries once on the primary when the provider rejects them, and health rule `skills.thought_signature` flags any run that still fails this way
- [x] Hiring desk read by candidate: messages carry the candidate they are about (`hiring_messages.application_id`, migration 0133, backfilled from run subjects); the thread groups and filters by candidate, the composer speaks about the filtered candidate, run failures name the agent by its label, and rejection cards leave out candidates who moved on since the batch was proposed; workflow run threads get the same chips and grouping (requests of runs a workflow adopts carry their candidate), without the composer scoping
- [x] Fix: agents are always named by their label ("L3 panel agent"), never their internal id ("panel_l3") — one `agentDisplayName` helper for the desk, workflows and admin screens, old saved messages read with the label, and a test fails on any new raw-id fallback
- [x] "Ask the agents" renamed "Give the agents a task" (for existing roles) and points new hiring needs to the Hiring desk; the HR copilot is labelled "Help and questions" with a link to the Hiring desk

## Agentic platform — Phase 6a: hiring desk (2026-10-07)

- [x] Hiring desk (`/desk`): one chat thread per hiring need; the desk asks one short question at a time until role, location, experience, openings and must-have skills are known, then shows similar roles as cards
- [x] Continue with an open role, create a new role (drafted as the person, then completed and submitted by the Requisition agent), or reuse an earlier role's approved JD (applied on approval, audited as `jd.reused`)
- [x] Runs working for a thread post their results, approval / decision / question cards (decidable in the thread) and, after matching, a ranked candidate list
- [x] "Talk to the first 5" or ticked candidates start the Screening agent; switched-off agents are reported in the thread
- [x] Migration `0030` (`hiring_conversations`, `hiring_messages`, `agent_runs.conversation_id`); `hiring_desk` AI ledger slug; `scripts/agent-phase6a.test.ts` (12 tests) in CI; user manual section; local demo seed includes two desk threads
- [ ] Next: 6b voice agent integration (screening calls) once the in-house voice API is available

## Agentic platform — Phase 5: hardening and scale (2026-10-06)

- [x] "Act and notify" now notifies: actions run without approval are listed for the person the agent works for (bell + Agents → "Acted for you") until marked seen; "autonomous" runs them silently (still in activity and audit)
- [x] Autonomy recommendations in Agent settings — per agent, measured over 30 days (decided requests, approved unchanged, edited, rejected, reported actions, tool errors, failed runs, open issues, days at the level), raise / lower / hold with the reason and an Apply button; template pre-approval hints; never applied automatically, saves audited with `viaRecommendation`
- [x] Dry-run replay of a finished run (HR head / CBO / owner): current definition, reads for real, writes / external / human steps simulated, no tasks or audit side effects; side-by-side comparison with a tool-sequence diff
- [x] Prompt-injection tripwire on untrusted tool output (step flag, audit, new `tools.injection` health rule — 12 rules)
- [x] Alert channels: e-mail to owner / HR heads / CBOs and an optional HMAC-signed webhook, once per serious or critical issue, audited
- [x] OpenTelemetry trace export (OTLP/HTTP JSON) to the org's own collector — ids, steps, timings and token counts only; encrypted headers; back-off; test buttons
- [x] Platform agent console (`/platform-agents`, super admins): scheduler, totals, per-organisation, per-agent cost and latency (run and model-turn p50 / p95, tokens per run, tool error and edit rates), per-model, recent failures
- [x] Migration `0029` (`agent_runs.mode / replay_of / otel_exported_at`, `agent_steps.notify_state / injection_suspected`, `agent_issues.notified_at`, `agent_telemetry_settings`); `scripts/agent-phase5.test.ts` (17 tests) in CI
- [x] Agent observability redesign: overall health summary, KPI tiles with 14-day sparklines, 14-day trend charts (runs by outcome, token usage, human-in-the-loop requested vs decided, tool calls succeeded vs failed, wait for a person against the SLA, AI p95 latency against the health threshold, runs by agent) and compact per-agent cards whose element rows open the detail drawer; the local demo seed now carries 14 days of history
- [ ] Not built: one-click undo of notified actions; per-replay model choice and a separate sandbox organisation; automatic cost / latency tuning

## Agentic platform — Phase 4: offer → pre-onboarding → release (2026-10-06)

- [x] Shared cores: `createOfferCore` (agents start at `draft`), `advanceOfferCore` (emits `offer.status_changed`; agent actions marked `via: "agent"` in the trail), `generateOfferLetterCore`, `reviewOnboardingDocCore`; a `onboarding.document_received` event when documents are filed
- [x] Offer agent — reads the candidate's compensation, the requisition band, the recorded hiring decision and internal parity (same role, last 12 months); drafts the offer **inside the approved band** (outside the band it must ask a person), generates the letter, submits it, and requests HR head then CBO approval with a brief
- [x] Pre-onboarding & release agent — readiness and extracted documents, compensation cross-check, document request email to the candidate (pre-approvable; catalogue types only), HR validation request, and the release request once every required document is verified
- [x] Inbox gates: offer approval (HR head → CBO, performed as the decider), document validation (approve verifies, decline rejects with the reason the candidate sees), offer release (HR head; refused until pre-onboarding is complete; moves the candidate to offer released); decisions on the Offers page close matching inbox requests
- [x] Orchestrator: hiring decision → Offer agent; offer approved → Pre-onboarding agent; a document arriving after approval → Pre-onboarding agent
- [x] New candidate email: pre-onboarding document request (offer email toggle)
- [x] Human-in-the-loop contracts changed again, so every existing agent moved one version under change control; lock covers 11 agents
- [x] `scripts/agent-phase4.test.ts` (8 tests) and real-agent evals for both new agents in CI

## Agentic platform — observability and health (2026-10-06)

- [x] Agent health engine (`src/server/agents/health.server.ts`, migration `0027`): 11 rules across harness (stuck runs, failure bursts), human-in-the-loop (requests past the 48 h SLA, serious after 120 h; high decline rate), tools (error rate), AI skills (error rate, p95 latency), budget (paused), definition (churn under running work), audit (write / external action without its audit entry) and orchestrator (failed or stale lifecycle events); evaluated every 5 minutes by the scheduler; issues open, re-see, escalate and auto-resolve; opened / resolved / acknowledged are audited
- [x] Scheduler heartbeat — a stopped scheduler is reported on read (it cannot report itself) in the observability page and the bell
- [x] Serious and critical issues reach the HR head / CBO / owner in the notification bell until acknowledged
- [x] Agent observability page (Governance → Agent observability): scheduler status, 7-day KPIs, detected issues with the rule that fired and its plain-language condition, and a panel per agent with every element's status and metrics (identity & definition, harness, human-in-the-loop, tools, AI skills, evals, budget, audit, orchestration), a 14-day runs chart and busiest tools
- [x] Fix: `candidate_notes.org_id` now cascades on organisation delete (migration `0028`) — deleting an organisation with notes failed, including platform tenant deletion
- [x] `scripts/agent-health.test.ts` (8 tests) in CI; `scripts/seed-agent-demo.ts` seeds observability activity locally
- [x] Agent detail drawer — click an agent (or any element on its card): identity & settings, every assigned tool with its risk, input contract, 7-day usage and last error, AI skills with the tools that use them, the harness limits / autonomy matrix / human-in-the-loop tools / instructions and recent runs, open and decided human requests, evals, audit events, and open and resolved issues

## Agentic platform — Phase 3: interviews → evaluation (2026-10-06)

- [x] Shared cores: `scheduleInterviewCore` (round, stage, candidate invite with calendar file) and `createMeetingLinkCore`
- [x] Interview coordinator — books the next round for candidates who advanced: panel limited to active members (prior interviewers first, then hiring managers / department heads), proposed working-hours slot, optional Zoom / Meet / Teams link; the candidate invite is reviewed unless the interview invitation is pre-approved. No calendar free/busy integration yet — slots are proposals a person reviews
- [x] Evaluation agent — debrief across match, screening, assessment and every scorecard (disagreements surfaced), organisation-wide selection-parity check, and a hiring decision request
- [x] Another interview round (Evaluation agent 1.4.0): when the hiring manager declines a hiring decision because they want one more round, the agent drafts it from the earlier rounds' feedback (`propose_extra_round`, gate `round_addition`); the hiring manager edits and approves it on the desk card; approving adds it to the role's plan (up to 3 rounds, for every candidate of the role), moves the candidate into it and the Interview coordinator arranges the panel and times; audited (`interview_plan.round_added`)
- [x] Hiring decisions as inbox gates for the hiring manager — approving a reject or hold moves the candidate as the decider; approving a select records the decision and emits `hiring.selected` for the Offer agent (Phase 4); declining changes nothing; stale proposals cannot be decided
- [x] Orchestrator: advancing into a round (by a verdict, not by booking) starts the coordinator; each submitted scorecard starts one evaluation per candidate
- [x] Follow-up agent v1.1.0 also chases interviews that ended without a scorecard; human-in-the-loop tool contracts are now part of every manifest hash (all agents bumped to v1.1.0 under change control)
- [x] `scripts/agent-phase3.test.ts` (9 tests) and real-agent evals for both new agents in CI
- [ ] Calendar free/busy integration for slot finding

## Agentic platform — governance hardening (2026-10-06)

- [x] Agent manifests (`src/server/agents/definitions.ts`): identity, version, accountable owner, responsibility, permission scope, must-never list, gates, risk tier, evals; tools declare the AI skills they call
- [x] Version per run — `agent_definitions` stores each manifest version once by content hash (migration `0026`); runs record the definition they executed under; mid-run definition changes recorded and audited
- [x] Change control — `scripts/agents.lock.json` (`bun run agents:lock`); CI fails on a manifest change without a version bump and on any live agent without a real-agent eval
- [x] AI attribution — `ai_usage_events.agent_run_id` for every request inside a run, including AI calls inside tools
- [x] Monthly token budget enforced — over-budget agents pause (re-checked hourly, resets monthly), audited once, surfaced in the notification bell
- [x] Run lifecycle audit — started / completed / failed / definition changed / budget paused / exported
- [x] Real-agent eval scenarios for all seven live agents (`scripts/evals/scenarios.ts`); governance suite `scripts/agent-governance.test.ts`
- [x] Agent register (Governance → Agent register) and per-run trail export (JSON, vendor-neutral)

## Agent workflows (2026-11-16)

- [x] Migration `0083`: `agent_workflows`, `agent_workflow_versions` (immutable, trigger event + graph hash), `agent_workflow_grants`, `workflow_runs` (one per workflow and event, with history)
- [x] Canvas builder (`@xyflow/react`): trigger, agent (stock or studio, goal with `{{fields}}`), condition (yes / no), end; drag, connect, edit, delete
- [x] Graph rules (one trigger, connected, no loops, one way out except conditions, known agents and fields) and dry-run tests (sample event + each agent's outcome → path)
- [x] Approve → publish → grant per organisation (studio agents must be granted there first); withdrawal cancels live runs
- [x] Engine: orchestrator starts matching workflows for granted organisations; agents start through `startRun` with the org's switch, de-duplication and owner principal; finished runs move the flow on
- [x] Tests: `scripts/agent-workflows.test.ts`
- [x] Ready-made workflows (start from a template: shortlist → screening/follow-up, approved role → JD, JD → publish → advertise, final round → evaluation) and a real-agent test scenario in `docs/agent-workflows.md`
- [x] Build with chat: describe the flow, the assistant drafts the graph and dry-run tests onto the canvas (checked with the Test rules, one repair turn; `workflow_assistant` feature, organisation's own key; drafts only) — `scripts/workflow-assistant.test.ts`
- [x] Going live: go-live check per organisation (AI key, agents on, studio grants) on the Organisations tab, Agent settings → Workflows for the organisation (Switch on shortcut, recent runs) and a bell item until ready
- [x] Workflow app and API: `/w/<id>` per granted workflow (start, follow, decide in place) and `/api/workflows/…` with organisation-issued, hashed, revocable keys (migration `0087`)
- [ ] Webhooks when a run waits on a person or ends; MCP tools for workflows
- [x] Hiring-need (manual) trigger — started by the super admin (Run now); wait-for steps on the flow's own role with "only when" and a timeout; report steps; PDF and Excel run reports (migration `0084`)
- [ ] Approval steps on the canvas (people decide inside agents today); triggers from studio-built events

## Agent studio 2 — studio agents in the app (2026-11-16)

- [x] Migration `0082`: studio agent lifecycle (draft → tested → approved → published), `studio_agent_versions` (immutable manifests), `studio_agent_grants` (organisations the super admin picks)
- [x] Build from the whole tool catalogue (adapted or new); risk tier, accountable role, human decisions, scope; identity-bound tools (panel, live calls, call review) excluded
- [x] Test with sample data before approval: stand-in tools with the real contracts return the scenario's data in a test organisation on its own AI key; checks recorded per version (`studio-test.server.ts`)
- [x] Approve (tested version only, self-approval recorded) → publish → grant / withdraw per organisation (withdrawal cancels open runs)
- [x] Runtime: `studio:<slug>` types resolve to the published version only where granted; runs pin their version; `agent_studio` AI feature; hosted API and MCP run studio agents in a granted workspace
- [x] Organisations see granted studio agents in Agent settings (switch, autonomy, budget, start a run); health rule `definition.studio_agent_failing`
- [x] Agent workflow builder (see below)

## Agent studio — platform blueprints (2026-11-16)

- [x] Platform super admin only (`/platform-agent-studio`, `requirePlatformAdmin`); organisations never see it
- [x] `agent_blueprints` / `agent_blueprint_keys` (migration `0080`); runs record `blueprint_id` / `blueprint_version`
- [x] Adapt a stock agent to another domain: rewrite name, responsibility, instructions and must-never; drop, rename and re-describe its tools (inputs unchanged). Locked: injection and operating rules, human tools, gate-verb ban (renamed tools included), no foreign tools, steps ≤ stock
- [x] Runtime aliasing: the model sees renamed tools, the real tool runs; only hosted runs in the blueprint's workspace organisation, never in-app runs
- [x] Portable package `ats-agent-package/2` (vendor-neutral) and hosted API / MCP with hashed keys, per-key rate limit, workspace-owner principal, audit (`platform.agent_blueprint.*`)
- [x] Tests: `scripts/agent-blueprints.test.ts`
- [ ] Health rule for repeated invalid-key calls (needs a failure counter)

## Agentic platform — Phase 2: intake → match → screen (2026-10-06)

- [x] Pipeline cores (`src/lib/pipeline.server.ts`) shared by the screens and agent tools — stage moves, adding talent-pool candidates (now verifies the candidates belong to the organisation, closing a gap in `addApplicationsToRequisition`), candidate notes; `createAssessmentCore`
- [x] Rejection batches as inbox decisions — the Intake agent proposes rejections with a reason per candidate tied to the requisition's requirements; approving rejects them as the decider (anyone who moved meanwhile is skipped), declining rejects nobody; agents cannot reject on their own
- [x] Intake & matching agent (score new applications, review held candidates, shortlist / reserve with reasons, propose rejections, top up from the talent pool), Screening agent (screening kits, assessments with email invite and reminder, proceed / hold notes), Follow-up agent (daily overdue sweep: approvals, JD reviews, unanswered agent requests, incomplete assessments; reminders to members)
- [x] New emails: candidate assessment invitation (pre-approvable for agents) and internal member reminder
- [x] Orchestrator: shortlists start the Screening agent; sweeps start Intake for approved roles with unscored or held applications (6 h cooldown) and one Follow-up per organisation per day — only for switched-on agents
- [x] `scripts/agent-phase2.test.ts` (11 tests) in CI

## Agentic platform — Phase 1: requisition → JD → publish (2026-10-06)

- [x] Lifecycle cores (`src/lib/requisitions.server.ts`) shared by the screens and agent tools; every requisition / JD change emits a domain event (`agent_events`); trails mark agent actions `via: "agent"`; migration `0025` records who raised each requisition
- [x] Orchestrator v1 — requisition approved → JD agent; JD changes requested → JD agent (with the reviewer's comment); JD approved → Publishing agent; never duplicates an active run; inline best-effort kick after events and decisions, scheduler tick remains the source of truth
- [x] Requisition agent (similar roles → draft → market band with sources → scoring weights → submit → approval brief through DH → HR → CBO), JD agent (draft / revise → DH review; 1.6.0 files the person's own JD word for word — read from the hiring thread, never retyped — and fills only blank skills / experience on the requisition), Publishing agent (internal posting, LinkedIn draft, board publish always reviewed by a person and only for an HR-head principal), Copilot (plans, `start_agent` confirmation)
- [x] Inbox gates tied to real records — approving or declining a requisition / JD request in the Decisions inbox performs the real approval step as the decider, with their role checked; decisions made on the regular pages close the matching inbox request
- [x] Agents are opt-in (off until switched on in Agent settings); "Ask the agents" on `/agents`; "Request changes" on a pending JD
- [x] `scripts/agent-phase1.test.ts` (real tools, cores and orchestrator; scripted model) in CI
- [ ] Live model verification with an organisation key (`bun run eval:agents`)
- [x] SLA chasing of approvers — delivered by the Follow-up agent (Phase 2)

## Agentic platform — Phase 0 foundations (2026-10-06)

Plan: `docs/agentic-plan.md`.

- [x] Gateway tool calling — `aiAgentStep` in `src/lib/ai-gateway.server.ts`: one provider-neutral agent turn (transcript + tool specs → text, tool calls, stop reason, usage) for OpenAI, Anthropic and Gemini native tool-calling dialects; org key only, every call in the `ai_usage_events` ledger under an `agent_*` slug, tool arguments returned unvalidated for the registry to check; `toolParameters` turns zod v4 schemas into tool JSON Schema; unit-tested with stubbed providers (`scripts/agent-gateway.test.ts`, in CI)
- [x] Agent tables and runtime — migration `0024` (`agent_policies`, `agent_events`, `agent_runs`, `agent_steps`, `agent_tasks`, `agent_metrics_daily`) and `src/server/agents/`: registry (agents list their tools; tools carry a zod v4 input, a read / write / external risk, optional template id and untrusted-output flag), autonomy policy (`suggest` / `act_and_notify` / `autonomous`, org-wide `'*'` pause), and the runtime — transcript-as-checkpoint runs on behalf of a human principal, lease/claim with reclaim, per-tick turn cap, step/token budgets, built-in `ask_human` / `request_approval` / `handoff`, approval tasks with edit-then-approve, role- or assignee-checked `resolveTask`, `cancelRun`, untrusted() fencing of third-party tool output, audit of every write/external action and decision; `/api/public/agent-tick` cron route; runtime suite against Postgres in CI (`scripts/agent-runtime.test.ts`)
- [x] Tool registry with agent identity in `audit_log` — runs act on behalf of a human principal; every write/external tool call is audited as `agent:<type>:<runId>` with `on_behalf_of`, every human decision as the deciding user
- [x] Agent settings page (`/agents/settings`, Governance) — org-wide pause, per-agent enable, autonomy (default `suggest`), pre-approved candidate emails (acknowledgement, stage update, interview invite — never the offer release mail) and monthly token budget; HR head / CBO / owner only, audited; agents not yet built are labelled "Not live yet"
- [x] Decisions inbox (`/agents`) — gates, action approvals (edit-then-approve, decline with reason) and questions routed by role or assignee (owner sees all); agent activity list with stop; agent requests in the notification bell and the dashboard "Needs you today" strip; provider error text never reaches the client; `scripts/seed-agent-demo.ts` seeds a local demo
- [x] Requests never outlive their work — a run that finishes, fails or is stopped closes its open requests; deleting a requisition, application, JD or offer, merging duplicates or erasing a candidate closes requests about them (and stops runs whose subject is gone), with a scheduler sweep as backstop; the Follow-up agent (v1.5.0), the notification bell and the inbox skip such requests, and deciding one says plainly that it no longer applies and does nothing (`src/server/agents/task-liveness.ts`, migration `0046` closes those already left open)
- [x] Observability foundation — `src/server/log.ts` structured JSON logger (OpenTelemetry field names, `LOG_LEVEL`), runtime logs every run turn, crash and tool error with `trace_id` / `run_id`; `agent_steps` are the trace spans; `rollupAgentMetrics` (each tick, today + yesterday, idempotent) fills `agent_metrics_daily`; Agent activity shows 30-day tiles (runs, tokens, decisions, edited-before-approval rate, average wait for a person) and a per-run step inspector with the trace id; model-call error text stays server-side
- [x] Eval harness — `src/server/agents/eval.server.ts` runs a scenario (goal, fake tools, scripted human responses, expectations on tool order, forbidden tools, gate routing, result text and step budget) through the real runtime in a throwaway org; `scripts/evals/scenarios.ts` (requisition completion + department-head gate; prompt injection inside a CV ignored) runs with scripted replies in CI and live via `bun run eval:agents` (`EVAL_PROVIDER` / `EVAL_API_KEY` / `EVAL_MODEL`, local DB only); registry gate guard refuses any tool that would approve, release, reject, hire, revoke, decline or accept (only `propose_` / `request_` / `submit_`)

## Lovable decoupling (2026-10-05)

ATSAgent builds, runs and deploys with no Lovable packages, routes, env vars or hosted services.

- [x] Build — `@lovable.dev/vite-tanstack-config` replaced by an explicit `vite.config.ts` (TanStack Start, Tailwind, tsconfig paths, React, Nitro `node-server` on build); `bun.lock` resolves from the public npm registry
- [x] Email — first-party transports only: SMTP (`SMTP_URL`), else Microsoft Graph client-credentials `sendMail` as the `EMAIL_FROM` mailbox (`MICROSOFT_OAUTH_*` keys) when the tenant blocks SMTP basic auth; `@lovable.dev/email-js`, `@lovable.dev/webhooks-js`, the `/lovable/email/*` routes and the four auth templates only they rendered are gone
- [x] Microsoft 365 careers mailbox (Integrations → Sourcing): an organisation that cannot forward careers@ presses Connect and signs in as that mailbox (ATSIQ's Microsoft app, delegated Mail.Read, rotated refresh token kept encrypted), or under Advanced pastes its own Entra app (application Mail.Read, limited to that mailbox by an application access policy); `/api/public/inbox-sync` reads new mail with attachments every run and files it through the same intake as forwarded mail — read-only, deduplicated by message id, failures shown on the card
- [x] Personal data encrypted at rest (DPDP Act): every stored file (CVs, ID, photo, payslips, letters, certificates) and the sensitive onboarding fields (document readings, typed education, experience and pay) AES-256-GCM encrypted; one-off backfill `scripts/encrypt-at-rest.ts`; erasing a candidate deletes their onboarding folder
- [x] Careers inbox — the Gmail reader behind Lovable's connector gateway is retired; mail arrives only through each organisation's careers address (signed inbound webhook), and `/api/public/inbox-sync` now scores what arrived
- [x] Leftovers — `@supabase/supabase-js`, the unused Supabase clients, editor-preview auth/error hooks, `.lovable/`, `supabase/` and `drizzle/migrations/` removed; DB types live in `src/lib/database.types.ts`, cron auth in `src/server/cron-auth.ts`
- [x] Config — `LOVABLE_CRON_SECRET(_PREVIOUS)` renamed to `CRON_SECRET(_PREVIOUS)`; migration `0023` moves `ai_settings` off the `'lovable'` provider default to `openai` / `gpt-5.5`

## HR quick wins (2026-10-01)

- [x] Requisition cards surface JD state at a glance — latest-version JD chip (draft / pending DH / approved / changes requested / no JD yet) plus a "Waiting N days — \<approver\>" line derived from the approval trail; flips live via `["jd_statuses"]` invalidation on every JD write
- [x] ⌘K command palette on every page — role-scoped navigation, quick actions and redaction-aware live search over candidates (slim projection, partner-pool rows never expose email/CTC and can't be probed by email) and requisitions
- [x] "Needs you today" dashboard strip — role-filtered counts, each landing where the action completes: approvals awaiting you, rounds awaiting scheduling, screening calls waiting (count-only `screeningQueueCounts` sharing the queue's CTEs so numbers can't diverge), SLA breaches, offers awaiting approval (exec); all-clear state; the four stat tiles are now links

## Screening triage queue (2026-09-30)

The recruiter never waits and never wonders: screening questions are prepared in the background the moment someone is shortlisted, and `/screening` is a role-scoped triage queue that stays seamless at 1000+ CVs.

- [x] Background preparation — migration `0022` (`screening_prep_jobs`, one job per application, upsert-on-shortlist), enqueue hook on the shared stage-transition choke point (covers recruiter moves, bulk moves and autoscore), backfill + retry worker (`screening-prep.server.ts`, ≤100/run, lease-reclaim, ≤3 attempts, vendor-neutral failure copy) and the `/api/public/screening-prep` cron route (devops registers it in Cloud Scheduler)
- [x] Matching-engine audit-trail fix — `persistMatchResult`'s auto-shortlist now journals the stage transition (and sends the shortlisted email) like autoscore and manual shortlists always did; first bulk scoring run after deploy emails every auto-shortlisted candidate
- [x] Slim queue endpoints — `listScreeningQueue` (50-row joined pages, true per-bucket counts under the current filters, no resume text or rationale on the wire) and `getScreeningCandidate` (single-candidate pane data, `resume_text` dropped); org-wide `listScreeningKits` retired
- [x] The queue UI — buckets with live counts (To call / Questions ready / Screened / All), seamless infinite scroll, split-pane triage with the ScreeningPanel embedded, CV download, match evidence, StageMover in place, keyboard triage (j/k/a/s/r), live pulse while background prep completes
- [ ] Register `/api/public/screening-prep` in Cloud Scheduler (devops; see infra/DEPLOYMENT-HANDOFF.md §7)

## Enterprise job-board connections (2026-09-29)

LinkedIn, Indeed and Naukri wired end-to-end on the existing integration-credential and cron primitives: connection setup, job-posting syndication and application ingestion. Every vendor path is partner-contract-gated, so adapters are capability-driven and the UI reports contract gaps honestly instead of pretending a happy path.

- [x] Connection foundations — migration `0018` (`requisition_board_postings`, `board_webhook_events`, `board_sync_state`, per-connection webhook tokens), per-org seeding of `source_integrations` rows (new orgs at creation, existing orgs backfilled), Indeed credentials moved to client id/secret/employer id
- [x] Adapter layer (`src/server/boards/`) — per-board `capabilities / publishPosting / closePosting / pollApplications / verifyDelivery / mapApplication`, all outbound calls via safeFetch, config-driven partner paths for Naukri/Indeed, LinkedIn reuse of the org OAuth connection + capability probes
- [x] Publishing — `publishToBoard` / `closeBoardPosting` (hr_head, audited, approved-requisitions only) with a "Job boards" panel on the requisition page; closing a requisition takes its postings down
- [x] Ingestion — per-connection webhook URL (token in path, Indeed `X-Indeed-Signature` HMAC verified timing-safe) + `/api/public/board-sync` cron (5th scheduler job) for polling backfill, stuck-event retries and 30-day event retention; intake reuses the shared candidate-intake core so dedupe, ack mail and scoring match the apply page
- [x] Connection-completion UX — enterprise checklist per board card on Integrations (credentials → test → webhook → contract capabilities → postings/applications), webhook rotate, "add missing board connections" fallback
- [x] One-press connect for Naukri/Indeed (2026-10-01) — connect panel on each card mirroring the LinkedIn one: Connect saves the pasted partner keys and verifies them against the board's token endpoint (`token_path`-aware, matching the adapters) in one press, Disconnect is the same audited credential removal, "What this connection can do" surfaces the adapter's honest contract detail, and each panel ships a ready-to-send request note for the board's account manager
- [ ] Live vendor verification — LinkedIn Job Posting/RSC contract, Indeed Apply registration and signed deliveries from Indeed itself, Naukri endpoint pack (all capability-gated until the partner paperwork lands)

## HRMS integrations (2026-09-29)

Study in `docs/hrms-integrations-study.md`: vendor API landscape (Keka, greytHR, Workday buildable today; Darwinbox, ZingHR, Adrenalin partnership-gated), recommended connector architecture reusing the existing integration-credential, outbox and cron primitives, and the phased plan below.

- [x] P0: connector foundations — "hrms" category on Integrations, adapter interface, sync engine + cron job, employee-master cache, field mappings
- [ ] P1: read connectors for Keka and greytHR (public APIs): employee and department sync
- [ ] P2: outbound platform — signed webhooks with delivery outbox and retries, scoped public REST API keys
- [ ] P3: on-hire push to Keka (incl. preboarding) and greytHR, hooked at the stage-transition choke point
- [ ] P4: Workday read via OAuth + RaaS/REST with a per-customer ISU setup guide; partnership track in parallel
- [ ] P5: CSV import/export templates for partnership-gated HRMS (Darwinbox, ZingHR, Adrenalin); direct adapters as vendor specs arrive; evaluate a unified-API aggregator behind a DPIA

## Copilot intelligence (2026-11-09)

- [x] Role-aware HR copilot: tool-calling turns through the gateway (`copilot` feature) replace the fixed 60-row snapshot; every lookup is filtered server-side by the person's roles (leadership / recruiter / manager / member — `src/lib/copilot-scope.ts`), tools outside a scope are never offered, recruiters never receive pay figures
- [x] Requisition status, approval trail and "waiting on whom, for how long", approvals waiting on the person (requisitions and offers), pipeline and stalled applications, department budgets (leadership), ontology overview and role profiles, governance summary (audit log, open agent issues, AI usage by feature — no vendor or model names)
- [x] Pool coverage (`src/lib/pool-coverage.ts`): strong fits per opening for every open role and ontology role, internal share, profile freshness, scarce skills — deterministic; card on Talent pool
- [x] Demand outlook (`src/lib/demand-outlook.ts`, migration 0070): eight quarters of requisitions per ontology role, a market signal (`demand_outlook` feature, zod-checked), emerging roles and coverage, ranked with evidence and confidence; thin history said plainly; cached weekly, refreshed by leadership; useful / not useful captured as training feedback
- [x] Hand-off: work the copilot proposes is stored on its answer and starts the agent Copilot only on the person's click (claimed once); health rule `skills.copilot_errors`

## AI governance and spend visibility (2026-09-28)

- [x] AI usage ledger (`ai_usage_events`): one row per provider request — organisation, module, provider, model, prompt/completion/total tokens, retry attempt, latency, outcome — written fire-and-forget from the gateway; OpenAI/Anthropic/Gemini usage frames harvested, transcription included, missing frames recorded as zero (never estimated)
- [x] Platform super-admin AI usage console (`/platform-ai-usage`): totals, daily stacked tokens, spend per module/organisation/model, filterable request log with pagination, CSV export
- [x] Vendor/model abstraction: AI provider and model names removed from the landing page, product catalogue (page and PDF/XLSX export), user manual, toasts/cards and all server-to-client payloads; a one-time migration (`0016`) scrubbed model ids already persisted in candidate activity trails. The organisation's own Integrations → AI model settings keeps provider and model choice (BYO keys)
- [x] Usage attribution fixes: careers-inbox CV parsing and Talent Brain AI now carry the organisation id so every ledger row resolves to a tenant

## Candidate communications (2026-09-27)

- [x] Candidate email outbox with queued delivery, retries and suppression
- [x] Four automatic email types: application acknowledgment, stage update, interview invitation and offer notification
- [x] Per-organisation toggles, reply-to address and timezone on Integrations → Candidate emails; platform SMTP relay does delivery

## Account security (2026-09-28)

- [x] One password policy everywhere (8–128 characters with upper, lower and digit) enforced server-side on registration, reset and change; new password must differ from current; show/hide toggles and a visible policy hint on every password field

## First-login guidance

- [x] Add a first-login, replayable integration-to-offer journey in the HR copilot and share its steps with the user manual

## Landing film + visual polish

- [x] Remove the landing-film explainer sentence and add an animated Talent Brain graph sequence
- [x] Render enterprise brand film and place it on the landing page
- [x] Remove the "Who pays for AI" note from integrations
- [x] Polish the dashboard shell, KPI band and panels
- [x] Polish the Talent Brain knowledge graph
- [x] Repair first-party sign-in and verify session persistence
- [x] Expand the film with CHRO dashboard, RoI and capability highlights
- [x] Review the dashboard and Talent Brain in the signed-in application

## Return on Individual (RoI) semantic layer — CHRO

- [x] RoI model: capability per hire from match evidence, scarcity, impact, innovation, trajectory, breadth
- [x] Cost anchor with honest fallback (offer where released, requisition budget otherwise)
- [x] RoI index normalised against the organisation's own median hire cost
- [x] Capability-to-goal engine: 10 programme blueprints, team readiness vs pool readiness, named contributors
- [x] Organisation strength / exposure readings, incl. single-person dependencies and dormant capability
- [x] Department rollups and individual-by-individual evidence view
- [x] Super-admin organisation switcher on the RoI page
- [x] Executive band on the dashboard answering the question up front
- [x] Review the accepted-offer test cohort in the authenticated preview

- [x] Replace landing film with a glossy real-page/data narrative
- [x] Verify RoI cards are computed from organisation evidence, not mock records
- [x] Harden interview scheduling, scorecard progression and audit trails
- [x] Add an explicitly labelled 50-person accepted-offer test cohort

## Pre-onboarding document validation

- [x] onboarding_documents table, private storage and org-scoped access
- [x] Extraction agent for ID, experience letters, payslips and certificates on the org's own AI key
- [x] Careers-inbox routing of offer-stage candidate documents
- [x] HR validation screen: original document beside the agent's reading, validate / reject / re-read
- [x] Offer release gated on validated mandatory documents
- [x] User manual and repository documentation updated

## Release validation and documentation

- [x] Production data reset (2026-10-28): all hiring data wiped in both organisations, with a backup taken first — supersedes the planned restore to immediately before 2026-09-22 22:13 UTC
- [ ] Run authenticated and public end-to-end workflow tests (run against the clean database)
- [x] Refresh repository product, deployment, security and verification documents
- [x] Refresh the in-app user manual and copilot knowledge source
- [x] Update the technical architecture document to the current implementation
- [x] Update and visually inspect the investor product document
- [ ] Run current security checks and resolve release blockers (basic scan passed; dependency scan parser blocked by URL-pinned xlsx package)
- [ ] Publish and verify the production release (after revalidation on the clean database)
- [x] Pre-onboarding: per-employer salary breakup captured verbatim; multi-page, scanned, merged and zipped uploads read as individual documents
- [x] Hiring desk: open decisions shown under their hiring-journey step (named for what they decide, age, who decides, Review jumps to the card; same-kind requests folded with a count, a panel review first); the generic line above decision cards removed; agents' reports in the conversation fold to one line
- [x] One-level requisition approval (migration 0105): an organisation owner can set Organisation → Requisition approval to "Department head only" (audited). The department head's approval is final, the server decides the hop, and a JD for the approved role is approved with it (JD agent 1.6.0 skips the review), so requisition → JD → candidate matching runs with one human approval
- [x] Aditi on by default: with no policy row the copilot agent is on (an explicit off or the org-wide pause still stops it); only a platform super user can switch Aditi on or off (enforced in saveAgentPolicy, locked with a padlock in Agent settings); others still tune her autonomy and budgets
- [x] Agent mode: workflow triggers set requisition approval (department head only / three levels), recorded on the role the flow raises (migration 0106, audited); new template "Hiring need → requisition → JD → CV matching (one approval)"
- [x] Talent-pool contact: pool matches get a one-time "your profile is being considered" email (`pool_match_intro`); invitations and introductions carry a signed opt-out link that stops matching and outreach (audited, migration 0113); one outreach email per person per 14 days across roles; people turned down after an interview round can be invited again, as the rejection email says (Sourcing agent v1.0.6)
- [x] Changing an approved role's weights asks to re-rank the whole pool now (CVs, AI reviews needed, rough minutes from the organisation's own review times) or save only; a ranking scored with earlier weights says so on Shortlists, the role's shortlist and Matching (migration 0116). One weights grid on the organisation template, requisition and Matching; Matching's pipeline list follows the pool filter
- [x] Candidate document upload link (migration 0134): the document request carries a private `/documents/<token>` page where the candidate uploads each document against its slot and sees received / accepted / send-again; files land on their application (no mail-address or file-name guessing), token stored hashed, one live link per application, 14-day expiry, Copy link / Close link in Documents, audited (Pre-onboarding 1.4.0)
- [x] Upload checks (migration 0135): government ID by type for the organisation's country with the name and number typed as printed, highest education certificate with qualification, institution and year; each upload is checked against the document and the candidate's record (kind, name, number, last three payslip months, CV qualification), shown to the candidate at once and to HR beside the original; typed ID numbers kept as the last four only
- [x] Consent and declarations (migration 0136): the upload page starts with a recorded consent; the candidate declares work history and current pay, checked against the CV and the pay & availability form; release needs consent, the declaration and a verified ID and education certificate; experience letters and payslips are requested after acceptance and checked against the declaration (Pre-onboarding 1.5.0)
- [x] Upload page: Workday-style education fields (level, degree by level, field of study, years, mode, grade) and a Submit to HR step once consent, details, ID and education certificate are in (migration 0137, audited, starts the Pre-onboarding agent)
- [x] Before the letter: education declared (certificate after acceptance), passport-size photo required, signed declaration at Submit (offer may be withdrawn if later proof disagrees); the released letter prints the verified photo and masked government ID (migration 0137, Pre-onboarding 1.5.0)
- [x] Scoring rules on the server (migration 0140): weights must total 100 for every scoring run, a must-have the scorer found missing holds the candidate (decided in code), a recruiter override needs a reason and is audited, a closed requisition is never scored, and one run at a time scores an application
- [x] Fair scoring (2026-12-18, recruiter tests NEW-R3, NEW-R2 B2/B3, TC-7, TC-32, B1): the scorer never sees name, contact details or graduation years and is told to ignore protected traits; only CV-evidenced (matched) skills clear the must-have hold, with an explicit alias table (K8s, JS, TS, Postgres, GCP) instead of substring guesses; the injection tripwire catches "ignore the JD / give this candidate 100" and a held score says why; any hold reads Hold at every score; Add candidate's CV parse uses the fenced, validated intake parser with years computed from job dates
- [x] Reuse unchanged scores (migration 0141): a re-score with the same JD, CV, weights, organisation profile and model returns the kept score with no AI call (recruiter tests TC-4, TC-31, NEW-R6); restoring weights restores the old scores exactly. Evidence: `scripts/score-drift-files.ts` on Manning Global (24 pairs × 5 runs) — per-skill verdicts were no steadier than today's scorer
- [x] Shortlists: the CSV holds the same rows, order and score floor as the page; Re-rank refuses a requisition that is not approved with the reason; drafts and roles waiting for approval are listed as "not ranked yet"
- [x] Browser walkthrough fixes (2026-12-18): Shortlists rows wrap on a phone (details full width, actions below; NEW-R20, TC-61); the matching page keeps unscored applicants listed whatever the score floor; a bulk scoring run that fails says why in its toast; a pool ranking that cannot run (no requirement profile, not approved, spend cap, failure) says why on the Shortlists page (`profile_match_runs.last_error`); a closed role is no longer told it is ranked "once approved"
- [x] Search robustness (2026-12-18): one reading of typed text everywhere (`src/lib/search-text.ts`) — quote marks (straight or curly), capitals and extra spaces no longer change a plain search in the talent pool box, Aditi's keyword counts, ⌘K, the screening queue and every list filter; a list filter needs each word in some field, never across two fields joined; C++, C#, .NET and Node.js are whole words in the pool box, Aditi's counts and the pool pre-rank (Java is no longer JavaScript); a skill on the profile counts in the pool box before the CV is indexed; Aditi finds a candidate by part of a name when only one matches, compares two names without CV numbers, and no longer lists found candidates as not found; ⌘K narrows its pages and actions; % and _ are literal in every search; e-mail and inbox-name lookups (platform admin, members, careers and inbound addresses) are exact, case-insensitive matches, never LIKE patterns
- [x] Aditi and the talent pool agree (2026-12-19): CVs a job portal limits to the role they came for stay out of Aditi's counts and other roles' matching, but Aditi now says how many it left out; the pool page badges them "Role only" on the row, shows "N role only" beside the count, and has a Role-only CVs view
- [x] Phone width (2026-12-19, TC-61 / NEW-R20): candidate names on the matching page and role titles on Shortlists keep their room at 390 px; the buttons and status wrap below instead
- [x] Experience shown one way (2026-12-19, found testing the Manning NOC Engineer JD): a JD that names only a minimum ("2 years") is stored as min 2 with no maximum and now reads "2+ years" on the requisition, list, apply page, careers job card, LinkedIn and distribution text instead of "2–0 years"; the pool pre-rank and the matching page's JD experience filter keep everyone at or above the minimum (`src/lib/year-band.ts`)
- [x] Short abbreviations typed without capitals (2026-12-19, found on Manning CVs): "noc", "Lte", "5g" find what NOC, LTE, 5G find in the talent pool box and Aditi's counts (14 = 14 for NOC on the sample) — the glossary knew them only as case-sensitive labels (`resolveTyped`); CVs still match the abbreviation as written
- [x] Older walkthrough issues (2026-12-18): JD import fills the requisition's pay band from yearly pay the JD states in the organisation's currency as whole amounts (anything else stays on the profile; budget left for approvers); matching-page scoring is attributed to the role and candidate in the AI ledger (`withApplicationSubject`); an automatic (AI) stage move never emails the candidate — a scoring auto-shortlist waits for a person; the shortlist server helpers moved to `src/lib/shortlist.server.ts` so no database code is reachable from the browser bundle
- [x] Recruiter test leftovers: archive import refuses empty / tiny files at upload and fails a file with no readable text on its first pass (no retries, even at the AI spend cap), so the import always finishes (TC-58); the HR head, CBO or owner can remove a finished import that brought candidates in, keeping the candidates (TC-65); candidate meta lines never show "· ·" (TC-64); the talent pool toolbar wraps on phones and shows Delete only to roles that may delete (TC-61, NEW-R17); bulk CV upload counts refreshed profiles apart from new ones (TC-53); /requisitions has search by code or title, status and department filters, sort and paging with "N of M requisitions" (TC-1, TC-42)
- [x] Matching runs survive the browser (migration 0142): the server saves each bulk-scored applicant inside its scoring claim, runs go five applicants per request with live progress and plain connection-lost / session-expired stops, no duplicate score rows, overrides kept across re-scores and flagged for review, "scoring in progress" shown on return; In pipeline filters by its shown score, pool list Show all, Add top N confirmed with the real count, closed roles take no new candidates, page weights savable to the requisition, phone-width layout and a picker that sees new requisitions (recruiter tests TC-3, TC-8, TC-14, TC-16, TC-17, TC-22, TC-35, TC-44, TC-61, TC-64; NEW-R8/9/10/15/16/21)
