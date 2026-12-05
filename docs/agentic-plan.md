# ATSAgent — agentic hiring plan

From requisition to released offer letter: a multi-agent system that does the
work, with people deciding at the points that matter (human-in-the-loop, HITL).

Status: **proposal** (2026-10-05). Decisions already taken are marked ✅;
open questions are in §12; a one-page inventory of
agents, tools, skills, harness, loops and observability is in Appendix A.

---

## 1. Goal and principles

ATSIQ today is a governed workflow app with AI _features_: a person clicks,
one model call runs, a person reads the result. ATSAgent turns that around —
**agents move each requisition through the lifecycle on their own and stop
for a person only when a decision needs one.**

Principles (non-negotiable):

1. **Agents act through the same doors as people.** Every agent action is a
   call to an existing server function (or a thin "tool" wrapper over its core
   logic) with the same `assertRole`, org scoping, transition tables and
   audit. No agent-only back doors, no direct SQL from the model.
2. **Governance stays human.** The approval chains already encoded in
   `REQ_TRANSITIONS` (`src/lib/requisitions.functions.ts:30`) and
   `OFFER_TRANSITIONS` (`src/lib/offers.functions.ts:31`), JD approval, and the
   pre-onboarding release gate are **always** human decisions. Agents prepare,
   summarise and chase; people approve.
3. **No silent rejection of candidates.** Agents may rank, shortlist and
   recommend; moving a candidate to `rejected` is a human decision (or an
   explicitly whitelisted, audited rule such as "missing work authorisation").
4. **Autonomy is a per-organisation dial, per agent** ✅ — `suggest` →
   `act_and_notify` → `autonomous` — and the dial never overrides principle 2.
5. **Candidate contact is drafted by agents and sent after approval** ✅, or
   auto-sent only for low-risk templates the organisation whitelists.
6. **Built on our own gateway** ✅ — multi-vendor (OpenAI / Anthropic /
   Google), org-owned keys, every request in the `ai_usage_events` ledger, no
   vendor names on the wire. We extend `aiJson` with tool calling rather than
   adopting a third-party agent framework.
7. **Everything is replayable.** Every agent run, step, tool call, model
   output and human decision is persisted, so any outcome can be explained to
   a CHRO, a candidate or an auditor.

---

## 2. What exists today (the foundation we build on)

| Lifecycle stage               | Today                                                                                                                                   | Code                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Requisition                   | Manual create; `draft → pending_dh → pending_hr → pending_cbo → approved` with server-built approval trail; on_hold / closed / rejected | `requisitions.functions.ts` (`createRequisition`, `advanceRequisition`), `req_status` enum                |
| JD                            | AI generate / import / parse; `draft → pending_dh → approved / changes_requested`; versioned; dedupe                                    | `saveJobDescription`, `approveJobDescription`, `jd-dedupe.ts`; AI: `jd_generate`, `jd_import`, `jd_parse` |
| Scoring weights               | AI-suggested weights per requisition                                                                                                    | `saveRequisitionWeights`; AI: `weight_suggest`                                                            |
| Compensation                  | Live market research with citations, org corrections                                                                                    | `market.server.ts`, `comp-knowledge.*`; AI: `market_benchmark`, `salary_research`                         |
| Publishing                    | Careers/apply link, IJP, LinkedIn feed post, Indeed/Naukri/LinkedIn job boards (contract-gated)                                         | `setRequisitionIjp`, `src/server/boards/`, AI: `linkedin_post`, `jobcard_qa`                              |
| Sourcing / intake             | Apply page, careers-address inbound webhook, bulk CV parse, Capture extension, talent pool, referrals, talent requests                  | `local-inbox.server.ts`, `capture.server.ts`, `intake.server.ts`; AI: `resume_parse`                      |
| Matching                      | Explainable JD↔CV score, background autoscore + auto-shortlist, social-claim verification                                               | `autoscore.server.ts`, `matching.functions.ts`; AI: `candidate_score`, `claim_verify`, `*_signal`         |
| Screening                     | Background screening-kit prep on shortlist, triage queue, audio transcription, grading                                                  | `screening-prep.server.ts`, `screening.*`; AI: `screening_kit`, `screening_grade`, `audio_transcribe`     |
| Assessment                    | Generated assessments + scoring via tokenised link                                                                                      | `assess.$token.tsx`; AI: `assessment_generate`, `assessment_score`                                        |
| Interviews                    | Scheduling with Meet / Teams / Zoom, interviewer portal, scorecards                                                                     | `interviews.functions.ts` (`scheduleInterview`, `submitScorecard`)                                        |
| Offer                         | `draft → pending_hr → pending_cbo → approved → released → accepted/declined/revoked`; AI letter from template; PDF                      | `offers.functions.ts`, `offer-letter-pdf.ts`; AI: `offer_letter`                                          |
| Pre-onboarding (release gate) | Document collection, AI extraction, HR validation; release blocked until ready                                                          | `onboarding.*` (`readinessFor`); AI: `doc_extract`                                                        |
| Candidate comms               | Email outbox (ack, stage update, interview invite, offer) with per-org toggles, retries                                                 | `email-outbox.server.ts`, `process-email-outbox` cron                                                     |
| "What needs me"               | Live-derived action inbox (`approval / interview / offer / invite / stale`) + "Needs you today" strip                                   | `notifications.functions.ts`                                                                              |
| Copilot                       | Read-only Q&A over a JSON data snapshot; one `aiJson` call per message; no actions                                                      | `copilot.functions.ts:179`                                                                                |
| Stage machine                 | Application stages + allowed transitions + reasons; single choke point journals every move                                              | `lifecycle.ts`, `stage-events.server.ts` (`recordStageTransition`)                                        |
| Background work               | Lease/claim job tables + cron routes (`screening_prep_jobs`, `email_outbox`), bearer `CRON_SECRET`                                      | `src/routes/api/public/*`, `src/server/cron-auth.ts`                                                      |
| Governance                    | `audit_log` + `writeAudit`, roles matrix, tenant predicates, `untrusted()` + `INJECTION_RULES`, zod-validated model output              | `auth.middleware.ts`, `src/server/audit.ts`, `docs/roles-and-rights.md`                                   |

**Gap summary.** The pieces of an agent system are mostly here — state
machines, approval rules, workers, an outbox, a ledger, injection defences.
What is missing:

- **Tool calling / multi-step loops** in the gateway (it is single-shot JSON,
  `ai-gateway.server.ts:342`).
- **A runtime** that persists runs and steps, resumes after a human decision,
  and enforces budgets.
- **An orchestrator** that notices "this requisition is now X" and dispatches
  the right agent.
- **A decisions inbox** where agents put work in front of people and wait.
- **Per-org agent policy** (the autonomy dial, whitelists, budgets).

---

## 3. Target architecture

```
                 ┌──────────────────────────────────────────────────────────┐
  people ───────▶│  UI: Decisions inbox · Agent activity · Copilot (chat)   │
                 └──────────────▲───────────────────────────┬───────────────┘
                                │ approve / edit / reject   │ "hire 3 SREs…"
                 ┌──────────────┴───────────────────────────▼───────────────┐
  domain events ▶│  ORCHESTRATOR (deterministic, per requisition)           │
  (stage moved,  │  reads lifecycle state → decides next agent → dispatch   │
   CV arrived,   └──────────────┬───────────────────────────────────────────┘
   time elapsed)                │ agent_runs (queued)
                 ┌──────────────▼───────────────────────────────────────────┐
                 │  AGENT RUNTIME (worker, lease/claim like screening_prep) │
                 │  loop: model ↔ tools · budgets · checkpoints · HITL wait │
                 └──────┬──────────────────────────────┬────────────────────┘
                        │ tool calls                   │ model calls
                 ┌──────▼─────────────┐        ┌───────▼──────────────────┐
                 │ TOOL REGISTRY      │        │ AI GATEWAY (extended)    │
                 │ wraps existing     │        │ aiAgentStep(): tools,    │
                 │ server logic; same │        │ multi-turn, 3 vendors,   │
                 │ assertRole + audit │        │ ledger, BYO key          │
                 └──────┬─────────────┘        └──────────────────────────┘
                        ▼
                 Postgres (existing tables + agent_* tables) · email outbox · S3
```

### 3.1 Orchestrator — deterministic, not an LLM

The orchestrator is ordinary code: a per-requisition **pipeline state**
derived from the tables that already exist (requisition status, JD status,
posting state, applicant counts per stage, interviews, offers). On every
domain event it evaluates rules such as:

| When                                                      | Dispatch                                       |
| --------------------------------------------------------- | ---------------------------------------------- |
| requisition created (or a hiring request arrives in chat) | Requisition agent                              |
| requisition `approved`, no approved JD                    | JD agent                                       |
| requisition + JD approved, not published                  | Publishing agent                               |
| new application / CV arrives                              | Intake & matching agent                        |
| candidate `shortlisted`                                   | Screening agent                                |
| screening graded "proceed"                                | Interview coordinator agent                    |
| all scorecards in for a round                             | Evaluation agent (debrief + recommendation)    |
| recommendation `select` confirmed by hiring manager       | Offer agent                                    |
| offer `approved`                                          | Pre-onboarding agent → release prep            |
| anything stalled past SLA (`stalledDays`)                 | Follow-up agent (chase the human or candidate) |

Why deterministic: routing must be explainable, testable and cheap; the model
is used **inside** agents for judgement and drafting, never to decide who gets
to approve what. An LLM "planner" is used only by the Copilot to turn a chat
request into orchestrator commands (§4.10).

Events come from one place: a small `agent_events` outbox written by the
existing choke points (`recordStageTransition`, `advanceRequisition`,
`advanceOffer`, intake, scorecard submit) inside the same transaction, drained
by the orchestrator worker. This reuses the outbox pattern of `email_outbox`.

### 3.2 Agent runtime

A worker (cron route `/api/public/agent-tick`, lease/claim exactly like
`screening_prep_jobs`) that:

1. claims a queued `agent_run`, loads its checkpoint;
2. loops `model → tool calls → results` via the extended gateway until the
   agent returns a final answer, **requests a human decision**, or hits a
   budget (max steps, max tokens, wall-clock);
3. persists every step (`agent_steps`) before executing the next one, so a
   crash or deploy resumes cleanly;
4. on a HITL request, writes an `agent_task`, sets the run to
   `awaiting_human`, releases the lease; the human's answer re-queues the run
   with the decision appended to its context.

Long waits (approvals that take days) cost nothing: the run is just a row.

A tool may declare a read-only `precheck`: before a person is asked to
approve a call, it says why the call is pointless now (it would repeat, or is
already done), and that reason goes back to the agent instead of an approval
card. The orchestrator re-registers agents if a reloaded module graph finds
the registry empty, and logs `agent.orchestrator.agent_missing` rather than
dropping an event silently.

Every model call is told today's date at the top of its system prompt
(`withToday` in the gateway): without it a model reasons from its training
cutoff, and a role that started this year reads as "future-dated".

### 3.3 Gateway extension (`aiAgentStep`)

Add one function next to `aiJson` in `src/lib/ai-gateway.server.ts`:

```ts
aiAgentStep({
  orgId, feature,            // ledger slug, e.g. "agent_requisition"
  system, messages,          // multi-turn transcript (user/assistant/tool)
  tools,                     // [{ name, description, inputSchema (zod → JSON Schema) }]
}): Promise<{ ok: true; message; toolCalls: {id,name,args}[]; usage } | AiError>
```

- Implemented for all three providers' native tool-calling formats, behind
  the existing `resolveAiConfig` (org key only, no platform fallback).
- Every call logs to `ai_usage_events` (as today) with the agent feature slug
  plus `run_id` / `step` in the ledger detail.
- Tool arguments are zod-validated **before** execution; invalid args go back
  to the model as a tool error (bounded retries), mirroring the `aiJson`
  schema-retry.
- Untrusted text returned by tools (CVs, emails, documents) is wrapped with
  `untrusted(...)`; `INJECTION_RULES` stays in every agent system prompt; a
  tool result can never add tools or change the policy.
- No vendor/model names leave the server (existing invariant).

### 3.4 Tool registry

`src/server/agents/tools/*.ts` — each tool is `{ name, description,
input: zod, risk: "read" | "write" | "external", run(ctx, input) }`.

- Tools call the **core logic** of existing server functions (refactor
  handlers into `*.server.ts` cores where needed so both the RPC and the tool
  call share one implementation, the same way `recordStageTransition` is
  shared today).
- `ctx` carries `orgId`, the **acting principal** (§6.1), `runId`, and the
  policy. Tenant predicates are applied by the core logic exactly as today.
- `risk` drives the HITL policy: `read` always runs; `write` and `external`
  (anything that leaves the org — email, board post, meeting invite) are
  checked against the org's dial for that agent (§5).

Initial tool surface (each maps to existing code):

| Domain      | Tools                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Requisition | `get_requisition`, `draft_requisition`, `submit_requisition_for_approval`, `suggest_weights`, `research_compensation`, `find_similar_roles`    |
| JD          | `generate_jd`, `revise_jd`, `submit_jd`, `dedupe_jd`, `get_template`                                                                           |
| Publishing  | `draft_linkedin_post`, `publish_to_board`, `enable_ijp`, `job_card_qa`                                                                         |
| Pipeline    | `list_applications`, `get_candidate`, `score_candidate`, `verify_claims`, `move_stage` (non-reject), `propose_rejection`, `search_talent_pool` |
| Screening   | `build_screening_kit`, `grade_screening`, `send_assessment`                                                                                    |
| Interviews  | `find_slots`, `schedule_interview`, `remind_interviewer`, `summarise_scorecards`                                                               |
| Offer       | `draft_offer`, `generate_offer_letter`, `submit_offer`, `onboarding_readiness`, `request_documents`, `propose_release`                         |
| Comms       | `draft_candidate_email`, `send_candidate_email` (via outbox), `notify_member`                                                                  |
| HITL        | `request_approval`, `ask_human` (clarifying question), `handoff` (give up with reason)                                                         |

---

### 3.y Refused vs failed, readable rehearsals (migration `0043`)

A tool error is recorded as **refused** when a business rule or guardrail
said no (a plain, readable message — e.g. weights locked in approval) and as
**failed** when something broke or the agent called a tool wrongly
(`isRuleRefusal`; earlier steps classified by the same rule). Only failures
count towards error rates, the `tools.error_rate` health rule and daily
metrics; refusals are shown separately, in amber, with their message. Agent
cards state counts with their window ("Tool failures · 7 d: 2 of 32"), and
the efficiency table names its 30-day window. Every rehearsal (eval) has a
plain-language explanation in `src/lib/eval-catalog.ts` — what it sets up and
what must happen to pass — shown in the agent drawer and register with its
latest recorded result; CI fails if an agent declares a rehearsal without
one. "Try again" refuses while the same agent is already working on that
piece of work.

### 3.x Run limits per stretch of work (migration `0042`)

A run's step and token limits apply per **stretch** — the work between two
decisions by a person — not to the whole run: a run that waits on an
approval chain or a question is not a loop, and each decision starts a fresh
stretch (`agent_runs.leg_step_start` / `leg_token_start`). A hard ceiling of
four stretches' worth (`RUN_LIMITS.legCeiling`) still stops a looping agent.
The HR head / CBO can raise an agent's allowance in Agent settings → Run
limits (4–60 AI turns, 20,000–1,000,000 tokens per stretch; audited as
`agent.policy.updated`), which also applies to runs under way; the monthly
token budget remains the cost control. Older tool results are shortened in
what the model re-reads each turn (`compactForModel`); the run's own record
keeps them whole. A run stopped on its limits says what to do, and the
health rule `harness.run_limits` flags it while its work is still waiting
(serious at the ceiling).

## 4. The agents

Each agent = system prompt + tool subset + output contract + HITL points. All
share the runtime. "Gate" = a decision that is **always** human regardless of
the autonomy dial.

### 4.1 Requisition agent

- **Trigger:** a hiring request (chat, form, or HRMS replacement signal).
- **Does:** fills the requisition from intent + org history (similar past
  requisitions, departments, masters), suggests openings/experience/skills,
  scoring weights, CTC band from live market research with citations, and
  flags conflicts (budget above band, duplicate open req).
- **Gate:** submitting is fine; **DH / HR head / CBO approvals** stay human.
  The agent prepares an approval brief for each approver (why this role, band
  evidence, risks) and chases approvers past SLA.

### 4.2 JD agent

- **Trigger:** requisition approved without an approved JD; or "changes
  requested".
- **Does:** drafts from org templates + requisition, dedupes against the JD
  library, revises on DH feedback, keeps `syncRequisitionFromJd` consistent.
- **Gate:** **JD approval** by department head.

### 4.3 Publishing agent

- **Trigger:** requisition + JD approved.
- **Does:** job-card QA, LinkedIn/board copy, IJP posting per org rules,
  publishes to connected boards (capability-gated as today).
- **HITL:** `external` — first post per requisition needs approval unless
  whitelisted.
- **Channels first (v1.4.0):** `list_publish_channels` returns the real state
  of every channel — internal posting, the public apply link, the careers
  inbox address, and per board (LinkedIn, Naukri, Indeed) connected / switched
  on / may post on this connection (the adapter's own capability verdict, with
  the reason) / already live. The agent posts only where `canPost` is true and
  nothing is live, ends every post with the apply link, and where no board can
  post hands the person the drafted post, the apply link and the inbox address
  to share themselves.

### 4.4 Intake & matching agent

- **Trigger:** new application from any channel.
- **Does:** parse, dedupe, verify claims, score with evidence, place in
  `ai_screened` / `shortlisted` per the requisition's thresholds, propose
  rejections with reasons, and pull matching people from the talent pool and
  referrals when the funnel is thin.
- **Gate:** **rejection** is a proposal (`propose_rejection`) the recruiter
  confirms in bulk; shortlisting follows the dial.

### 4.5 Screening agent

- **Trigger:** `shortlisted`.
- **Does:** builds the screening kit (already backgrounded), sends the
  assessment, grades answers / transcripts, writes a proceed/hold summary.
- **HITL:** sending the assessment = candidate contact → approval or
  whitelisted template.
- **Assessment timeline (1.5.0, migration `0037`):** one policy per
  organisation (`assessment_settings`; defaults: due at the end of the 3rd
  working day in the organisation's time zone, first reminder after 2 days and
  another on the due day — at most 2, never twice within 20 h, working days
  only — overdue 2 days after the due date, link closes 7 days after sending,
  never before the due date). The invitation states that date; the link and
  reminders follow the same record (`due_at`, `closes_at`). A sweep
  (`src/lib/assessment-timeline.server.ts`) sends reminders when the
  Screening agent may email candidates on its own (its autonomy), otherwise a
  pop-up offers "Send the reminder"; flags overdue once (thread + pop-up:
  give more time, remind, screen by phone, decide without — each recorded and
  audited); closes the link. Submitting grades at once, refuses closed or
  waived links, tells the role's thread and raises `assessment.completed`:
  the Screening agent adds its proceed / hold recommendation and a person
  decides (interview, hold, not taken further) from the pop-up or the
  candidate's page. The Follow-up agent (1.4.0) no longer reminds candidates.
- **Recommendation and call kit (1.6.0):** `get_screening_status` gives the
  agent the whole written assessment (each area's score with the candidate's
  own words as evidence, strengths, red flags, summary) and the CV match with
  its risk flags labelled as automated inferences. The note is structured —
  recommendation; written assessment (direct evidence); CV match with each
  flag confirmed, contradicted or unverified; what to probe in the call — and
  never repeats a CV concern the assessment contradicts. When the assessment
  is submitted, the screening-call kit is rebuilt on it: it does not re-ask
  what the assessment established and probes its weakest areas and the CV
  inferences it left open. A completed assessment starts the agent only while
  the candidate is still at screening.
- **Agent pop-ups:** notifications stay derived live; those that need a
  person pop up (overdue, reminder waiting for approval, completed assessment
  to decide on) for the people who can act (TA, HR head, CBO, owner). "Later"
  snoozes for 4 hours, × dismisses (`notification_states`, per person); an
  item that escalates gets a new id and pops up again.

- **Pay & availability at screening (1.7.0, migration `0038`):** when
  `get_screening_status` shows the expected CTC or notice period unknown
  (`payDetails` — never the amounts), the agent sends
  `send_compensation_form`: a private `/pay/<token>` link (64 hex) asking
  current pay (fixed / variable), expected CTC, notice period, earliest
  joining date, competing offers, location and relocation, with explicit
  consent. It follows the assessment policy's timeline (due date, reminders —
  automatic when the Screening or Offer agent may send the
  `compensation_form` template on its own, otherwise a pop-up — overdue
  pop-up, closing). Answers land in `compensation_details` (latest value per
  field wins; the candidate profile's headline figures are kept in step) and
  are visible to TA, the HR head, the CBO and owners only (candidate page →
  _Pay & availability_), who can also enter or correct them from a call
  (`screening_call` / `recruiter`, audited without amounts; an open form
  closes once complete). Thread messages and nudges never carry amounts.
  Submitting raises `compensation.submitted`.

### 4.6 Interview coordinator agent

- **Trigger:** screening "proceed"; each round completed.
- **Does:** proposes panel from the requisition and past interviewers, finds
  slots, creates Meet/Teams/Zoom invites, sends candidate invites, reminds
  interviewers, chases missing scorecards.
- **HITL:** candidate invite → approval or whitelisted; panel choice → dial.
- **Candidate chooses the time (v1.3.0):** `find_interview_slots` reads the
  interviewer's free/busy from the connected Google Calendar (`freeBusy`) or
  Microsoft 365 calendar (`getSchedule`) — never event details — and proposes
  weekday 10:00–17:00 times in the organisation's time zone, ≥ 18 h ahead,
  spread over days, avoiding rounds already booked and times already offered
  to someone else (it says when no calendar could be checked).
  `offer_interview_slots` (`external`, template `interview_slots`) emails the
  candidate a private `/schedule/<token>` link (`interview_slot_offers`,
  migration `0033`); every time is re-checked as free when offered and when
  picked. Picking books the round through the shared scheduling core (meeting
  link, candidate invite, interviewer brief, stage), once — the offer is
  claimed before booking. "None of these work" records the candidate's words
  and tells the desk thread; unanswered offers expire (72 h at most, never
  past the first time). Health rule `interview.slots_unanswered`.
- **Interviewer brief:** every booking or re-schedule (agent, Interviews page
  or the candidate's pick) emails the interviewer a calendar file, the
  meeting link, a candidate summary, match and screening highlights, and links
  to the profile and the scorecard (internal mail, master switch only).

- **Plan, panels and outcomes (v1.4.0, migration `0034`):** each role has an
  interview plan (`requisitions.interview_plan`; null = the default from its
  must-haves): 1–3 rounds, each with a name, focus, competencies (the
  rubric interviewers rate) and panel size (1–3), plus a verdict policy.
  The coordinator books `panelSize` interviewers (`interviews.panel`), times
  that suit them all, and every interviewer gets the brief with the rubric.
  Scorecards are one per interviewer per round
  (`evaluations.evaluator_email`, unique per round); a round completes when
  every panel member has scored, and only then does anything move: a select
  before the final round opens the next one; under `recommend` (default) a
  hold or reject — and the final select — wait for the hiring manager; under
  `immediate` the round's verdict (the most cautious on the panel) moves the
  candidate. A round that did not happen (candidate no-show, interviewer
  unavailable, cancelled) is recorded with a note, the desk thread is told
  and `interview.missed` has the coordinator offer new times; health rule
  `interview.no_shows`.
- **Times not taken (v1.7.0):** when a candidate says none of the offered
  times work, or the link expires, `interview.slots_unanswered` has the
  coordinator offer different times honouring their note; after three offers
  for a round go unanswered, `offer_interview_slots` refuses and a person
  calls the candidate.
- **Round order (v1.6.0):** a round's times start only after the candidate's
  earlier round ends (`roundNotBefore`): `find_interview_slots` takes the
  application and level, and offering or booking an earlier time is refused.
  When one candidate advances or misses a round, the coordinator's run is
  theirs (subject = application), so its cost counts in their hiring cost.

### 4.7 Evaluation agent

- **Trigger:** all scorecards in for a round.
- **Does:** debrief summary across scorecards, screening and match evidence,
  contradictions between interviewers, a `select / hold / reject`
  recommendation with reasons, and a bias check (`scripts/bias-report.ts`
  logic) across the requisition's funnel.
- **Gate:** the **hiring decision** is the hiring manager's.
- **Decision timing (v1.2.0):** the agent debriefs every completed round but
  asks for the hiring decision only when it is due — the role's final round
  is complete, or a round's verdict is hold / reject. The runtime enforces
  it: a `hiring_decision` gate recommending select is refused until the final
  round is complete (`hiringDecisionBlocked`), so an offer can never start
  after round 1.

### 4.8 Offer agent

- **Trigger:** `select` confirmed.
- **Does:** proposes CTC within band using market research and internal
  parity, drafts the offer, generates the letter from the org template,
  submits for approval with a justification brief.
- **Gate:** **HR head and CBO approvals**; the agent never edits an offer
  after submission except through the `draft` path.

- **Answers and negotiation (1.1.0, migration `0035`):** release sets a
  private `offers.response_token`; the offer email links to `/offer/<token>`
  where the candidate accepts, declines (reason) or asks for changes
  (`counter`: expected CTC, joining date, note → status `countered`). The
  Offer agent revises a countered offer inside the band (`revise_offer`:
  `revision` + 1, back to draft, letter cleared, trail entry with the ask and
  the reasoning), regenerates the letter and takes it through HR head → CBO
  approval and release again. Health rule `offer.negotiation_loop` (3+
  revisions, still open).
- **Sent back (1.2.0):** an HR head or CBO who declines an offer at their
  step (Decline in the inbox — a reason is required — or **Send back** on the
  Offers page) returns it to draft with the reason on the trail
  (`offer.sent_back`); the thread is told and the Offer agent revises it for
  that reason inside the band (`revise_offer` also takes a sent-back draft),
  or asks a person when it cannot — never resubmitting unchanged. Approval
  cards state, from the system, where the CTC sits against the role's budget
  and band. `draft_offer` follows the role's interview plan: a one- or
  two-round role is ready for an offer once its final round is complete.
- **Expectation before the letter (1.3.0, migration `0038`):** `draft_offer`
  (and `revise_offer` on a sent-back draft) refuses — before anyone is asked —
  until the candidate's expected CTC and notice period are known; the agent
  sends the pay & availability form (or waits while it is open) and finishes.
  `compensation.submitted` restarts it for a selected candidate whose offer
  is not already with approvers. If the expectation is above the band
  maximum, drafting is refused until the HR head (or CBO) answers an
  `ask_human` in the same run: offer at the band maximum, seek a CBO
  exception, or stop. A draft above the band needs the CBO's answer in that
  run; below the band is always refused. `get_offer_context` carries the
  full compensation record, and every offer approval card states — from the
  system — the candidate's expectation and its source, the gap in money and
  %, the change on current CTC, notice and competing offers. Health rule
  `offer.pay_unknown`: a form closed unanswered while expected CTC or notice
  is still unknown near an offer.
- **Settled terms before approval (Offer 1.4.0, Pre-onboarding 1.3.0):**
  `advanceOfferCore` — the one path for agents, the inbox and the Offers
  page — refuses to send an offer for approval, approve it (HR head, CBO) or
  release it while the candidate's expected CTC or notice period, or the
  offer's joining date, is missing; the approval card says so from the
  system. The Offer agent always sets a joining date (earliest joining, else
  notice from today, next Monday). An approved offer that is not yet
  released can be sent back by the HR head (audited, on the trail, the
  thread told); once released, only revoking applies. Pre-onboarding
  documents are not requested until the terms are settled
  (`onboarding_status.termsMissing`; `request_documents` refuses).
- **Pay discussion before the letter (Offer 1.5.0, migration `0039`):** when
  the candidate's expectation is above the ceiling the HR head sets (the CBO
  too when it is above the band), the Offer agent does not hand off or
  draft: `propose_negotiation` records the ceiling (and who approved it),
  a proposed figure at or under it, levers that cost less than base pay
  (joining bonus, a pay review after N months, split / ESOPs), a call brief
  for TA and a warm message. `send_negotiation_message` has no template, so
  a person — the HR head — always approves (and may edit) the exact words,
  whatever the agent's autonomy; it is then sent as them with a private
  `/negotiate/<token>` link (accept · suggest another figure · ask for a
  call; once; closes on the assessment policy's timeline). TA can record a
  call's outcome at any time from the candidate page or the pop-up (never
  above the ceiling). Agreement raises `negotiation.agreed`: the Offer agent
  drafts at that figure (above the band only on a CBO-approved ceiling) and
  the approval card states what was agreed. A suggested figure, a call
  request, no answer or a closed link pops up for TA / HR; health rule
  `offer.negotiation_stalled`. Amounts never reach the thread, nudges or
  audit.
  Order: pay & availability at screening → interviews → selection → offer
  on the candidate's numbers (HR head first if above the band) → HR head →
  CBO → documents → release → the candidate accepts or asks for changes.

### 4.9 Pre-onboarding & release agent

- **Trigger:** offer `approved`.
- **Does:** requests documents, extracts and cross-checks them (identity,
  education, previous CTC vs claims), lists what HR must validate, and when
  `readinessFor` is green prepares the release.
- **Gate:** **document validation** and **offer release** stay with the HR
  head (existing release gate).
- **No chasing (v1.1.0):** `request_documents` refuses, before anyone is
  asked and again at send time, documents already received (not rejected) or
  requested and not yet due. `onboarding_status` names the offer
  (`offerId`, status, revision) that the release request needs.
- **Rejected documents (1.2.0):** a document HR rejects raises
  `onboarding.document_rejected`; the agent asks the candidate for a new copy
  at once (the due-date rule does not block a rejected type) with HR's reason
  in the email (`note`). The same file uploaded twice is not filed or read
  again.
- **Release email:** releasing (each revision) emails the candidate the letter
  PDF and the private answer link (`emailReleasedOffer`); a failure is logged
  (`offer.release_email_failed`) and never blocks the release.

### 4.10 Copilot (orchestrator front door)

The existing copilot (`copilot.functions.ts`) becomes conversational control:
"Open 3 backend roles for the Bengaluru platform team, similar to last
quarter's" → the copilot plans with **read tools + `start_agent` /
`explain_run` / `pause_run`**, shows the plan, and on confirmation hands
commands to the orchestrator. It keeps the guided-onboarding behaviour from
`src/lib/user-manual.ts` (per AGENTS.md product guidance).

### 4.11 Follow-up agent

Watches SLAs (`stalledDays`, approval ageing, missing scorecards, unanswered
candidates) and nudges the right person or drafts the candidate follow-up.
Mostly deterministic; uses the model only to draft messages.

---

## 5. Human-in-the-loop model

### 5.1 Three kinds of human touchpoint

| Kind                | Example                                                            | Blocks the run?                  |
| ------------------- | ------------------------------------------------------------------ | -------------------------------- |
| **Gate**            | requisition/JD/offer approval, release, rejection, hiring decision | yes — always human               |
| **Action approval** | send this email, publish this post, book this panel                | per autonomy dial                |
| **Clarification**   | "Two open reqs match — which one?"                                 | yes, until answered or timed out |

### 5.2 Autonomy dial (per org, per agent) ✅

| Level            | `write` tools (internal changes)                                            | Candidate messages                           | Job-board posts (LinkedIn, Naukri, Indeed)                |
| ---------------- | --------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------- |
| `suggest`        | proposal → approve                                                          | proposal → approve                           | HR head approves, post goes out as them                   |
| `act_and_notify` | run; the principal is told (bell + "Acted for you") until they mark it seen | run for pre-approved templates; else approve | HR head approves, post goes out as them                   |
| `autonomous`     | run (no notification; still in activity and audit)                          | run (every template)                         | run on boards the org pre-approved; else HR head approves |

Any member may ask for a job-board post; the approval card goes to the **HR
head** (not to the requester) and, once approved, the post is published as
that HR head, who is named in the audit trail.

Gates (§5.1) ignore the dial. Agents are **opt-in**: every agent is off
until the organisation switches it on, and starts at `suggest`, so value is
visible before trust is extended. One-click undo of a notified action is not
built; reversing it is a normal edit in the app.

**Autonomy recommendations (Phase 5).** Agent settings shows, per switched-on
agent, a recommendation measured over 30 days with its evidence. It never
changes anything itself — a person clicks Apply, and the save is audited with
`viaRecommendation`. Rules (`src/server/agents/autonomy.server.ts`):

| Recommendation                        | When                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| lower one level                       | a critical health issue is open                                                                                                                   |
| lower to `suggest`                    | ≥ 10 decided requests and > 25% rejected or > 40% edited before approval                                                                          |
| raise `suggest` → `act_and_notify`    | ≥ 20 decided requests, ≥ 90% approved unchanged, ≤ 5% rejected, ≤ 5% tool errors, ≤ 10% failed runs, no open serious issue, 14+ days at the level |
| raise `act_and_notify` → `autonomous` | ≥ 20 actions reported to the principal, ≤ 5% rejected, ≤ 5% tool errors, ≤ 10% failed runs, no open serious issue, 14+ days at the level          |
| pre-approve a template                | above `suggest`: ≥ 10 approvals of that template, ≥ 95% unchanged, none rejected                                                                  |

Otherwise it holds and says which condition is not met yet.

### 5.3 Decisions inbox

One place where agents' requests land, extending the live action inbox in
`notifications.functions.ts` with `kind: "agent"`:

- card = what the agent wants to do, why (evidence, sources), what happens on
  approve / edit / reject, and the run's trail;
- **edit-then-approve** for drafts (email, JD, offer letter);
- bulk approve for repetitive items (e.g. 40 proposed rejections, each with
  reasons);
- routed by role (same matrix as `docs/roles-and-rights.md`), with SLA
  escalation to the next approver;
- decisions are written to `audit_log` and fed back to the agent run.
- a gate tied to a requisition or JD performs the real approval step when
  decided in the inbox, as the deciding person (their role is checked by the
  same lifecycle core as the requisition page); a decision made on the
  regular pages closes the matching inbox request.
- a rejection batch lists every candidate with a reason tied to the
  requisition's stated requirements; approving rejects them as the deciding
  person (anyone who moved meanwhile is skipped), declining rejects nobody.
- a hiring decision goes to the hiring manager with the Evaluation agent's
  recommendation and rationale; approving a reject or hold moves the
  candidate as the decider, approving a select records it and hands it to
  the offer stage, declining changes nothing.
- offer approval goes to the HR head, then the CBO, and is performed as the
  decider; document validation goes to the HR head (approve verifies,
  decline rejects with the reason the candidate sees); offer release goes to
  the HR head and can only be requested once every required pre-onboarding
  document is verified.

### 5.4 Kill switches

Per-org "pause all agents", per-requisition pause, per-run cancel. Platform
super admin can disable an agent type platform-wide.

---

## 6. Security and compliance (maps to AGENTS.md invariants)

### 6.1 Agent identity

Each run executes **on behalf of a human principal** (the person who started
it, or the requisition owner for event-triggered runs) and is labelled as an
agent: `actor = "agent:<type>:<runId>"` with `on_behalf_of = userId`.

- `assertRole` is checked against the principal — an agent can never do what
  its principal could not.
- Gates additionally require the approving human's own session (the agent
  can't approve even if the principal has the role).
- `audit_log` gets `actor` = agent, `detail.on_behalf_of`, `detail.run_id`.

### 6.2 Invariants

- **Tenant scoping:** tools only reach data through core logic that already
  carries `eq(table.orgId, ctx.orgId)`; the runtime refuses a run whose
  context org differs from the row's org.
- **Untrusted text:** CV, JD, profile, mail and document content enter prompts
  only via `untrusted(...)`; tool outputs that carry such text are wrapped
  too; `INJECTION_RULES` is in every agent system prompt; a detected
  injection marks the candidate (`suspected_prompt_injection`) and forces
  `suggest` for that run.
- **Gate guard:** the tool registry refuses to register any tool whose
  name approves, releases, rejects, hires, revokes, declines or accepts —
  agents only get `propose_*`, `request_*` and `submit_*` variants, so a gate
  action can never be offered to a model.
- **Server-built trails:** approval trails stay server-built; agents can't
  write trail entries.
- **safeFetch only** for any URL a tool fetches.
- **Vendor neutrality:** agent UIs show "the agent", never vendor/model.
- **Ledger:** every model call through the gateway with an `agent_*` feature
  slug; per-org monthly agent budget with hard stop.
- **Rate limits:** the new cron route sits behind `CRON_SECRET`; new user RPCs
  inherit the server-fn limiter.

### 6.3 Agent governance (traceability)

Every agent is defined by a versioned **manifest** (identity, version,
accountable owner, responsibility, permission scope, must-never list, gates
it may request, risk tier, eval suite, instructions, tools and the AI skills
those tools use).

- **Version per run:** each manifest version is stored once
  (`agent_definitions`, keyed by content hash); every run records the
  definition it executed under, and a change mid-run is recorded and
  audited.
- **Change control:** `scripts/agents.lock.json` pins each agent's version
  and hash; CI fails if a manifest changes without a version bump, or if a
  live agent has no real-agent eval.
- **Attribution:** every AI request inside a run — model turns and AI calls
  inside tools — carries the run id in the AI ledger.
- **Budgets:** an agent over its monthly token budget pauses (not fails),
  is audited once and is surfaced to HR leadership.
- **Audit:** run started / completed / failed / definition changed / budget
  paused / exported, plus every write or external action and every human
  decision.
- **Register and export:** Governance → Agent register shows each manifest,
  version history and activity; any run's complete trail (definition
  snapshot, steps, decisions, audit, AI requests without vendor names)
  exports as JSON.

### 6.4 Fairness and explainability

- No automated final rejection (principle 3); every proposed rejection
  carries reasons tied to the requisition's stated requirements.
- Scores keep their existing evidence/explanations; the evaluation agent runs
  the bias report per requisition and flags skew to HR.
- Candidate-facing messages come from approved templates or approved drafts.

---

## 7. Data model additions

Following the repo rule: `drizzle/schema.ts` + idempotent SQL in
`drizzle/pg-migrations/` (next: `0024`) + regenerate `docs/er-diagram.md`.

| Table                 | Purpose                                                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_policies`      | per org × agent type: `autonomy`, whitelisted templates, budgets, enabled                                                                                                                 |
| `agent_events`        | domain-event outbox written by choke points; drained by orchestrator (lease/claim)                                                                                                        |
| `agent_runs`          | one run: org, agent type, subject (requisition/application/offer id), principal, status (`queued / running / awaiting_human / done / failed / cancelled`), checkpoint, budget used, lease |
| `agent_steps`         | ordered steps: model message, tool call (name, args), tool result (redacted), usage, duration, error                                                                                      |
| `agent_metrics_daily` | per org × agent × day rollup: runs, outcomes, steps, tokens, cost, p50/p95 latency, HITL wait, human-edit rate (feeds §9 dashboards cheaply)                                              |
| `agent_tasks`         | HITL items: kind (gate / approval / clarification), assignee role/user, payload, proposed action, decision, decided_by, decided_at, SLA                                                   |

---

## 8. UI changes

- **Decisions inbox** (new page + dashboard strip), §5.3.
- **Agent activity** on requisition, candidate and offer pages: a timeline of
  what agents did and why, with links to steps and the decision that
  unblocked them.
- **Agent settings** (Integrations → Agents): the autonomy dial per agent,
  template whitelist, budget, pause.
- **Copilot** upgraded from Q&A to plan-and-confirm (§4.10).
- Platform console: agent runs and spend across tenants (extends
  `/platform-ai-usage`).

---

## 9. Observability

Today the app has an AI spend ledger (`ai_usage_events`: feature, provider,
model, tokens, attempt, latency per request), `audit_log` for privileged
actions, the platform AI-usage console (`/platform-ai-usage`) and plain
`console.error`. There is no structured logger, request id, tracing or
alerting. Agents make this non-optional: a single hire becomes dozens of
model calls, tool calls and human waits spread over weeks, and every one of
them must be explainable.

### 9.1 What we capture

| Signal              | Contents                                                                                                                                                             | Where                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **Traces**          | one trace per agent run: run → steps → model call / tool call / HITL wait spans, linked to the triggering `agent_event` and to the requisition / application / offer | `agent_runs.trace_id`, `agent_steps` (span id, parent, timings) |
| **Structured logs** | JSON lines with `trace_id`, `run_id`, `org_id`, `agent`, `tool`, level, message; request id on every server-fn/route call                                            | new `src/server/log.ts`; stdout → Cloud Logging                 |
| **Metrics**         | runs started/finished/failed, steps per run, tool error rate, tokens and cost, p50/p95 latency, HITL wait time, gate blocks, retries, injection detections           | `agent_metrics_daily` rollup + log-based metrics                |
| **Quality**         | human-edit rate, approval vs rejection of proposals, override reasons, recommendation-vs-decision agreement                                                          | derived from `agent_tasks` decisions                            |
| **AI spend**        | per call, as today, plus `run_id` / `step` so cost rolls up to a run, requisition, agent and org                                                                     | `ai_usage_events` (extended)                                    |
| **Audit**           | who (agent on behalf of whom) did what, every gate decision                                                                                                          | `audit_log` (unchanged invariant)                               |

### 9.2 Where people see it

| View                        | Audience                   | Shows                                                                                                                     |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Agent activity timeline** | recruiter, HR, hiring team | on each requisition / candidate / offer: what each agent did, why, evidence, and which human unblocked it                 |
| **Run inspector**           | HR head, org owner         | one run step by step: prompts (redacted), tool calls, results, decisions, cost, timings; dry-run replay and comparison ✅ |
| **Org agent dashboard**     | HR head, CHRO, org owner   | throughput per stage, time saved, approval wait times, human-edit rate per agent, spend vs budget                         |
| **Platform agent console**  | platform super admin       | runs, failures, latency and spend across tenants (`/platform-agents`) ✅; vendor detail stays here only                   |

### 9.3 Health rules and alerts (implemented)

The health engine evaluates a fixed rule set every 5 minutes per
organisation. A firing rule opens an issue (organisation × agent × rule) with
a severity; re-firing updates it; a rule that stops firing resolves it.
Openings, resolutions and acknowledgements are audited. Serious and critical
issues appear in the HR head / CBO / owner notification bell until
acknowledged; every issue is listed on Governance → Agent observability.

| Element           | Rule                       | Severity          | Fires when                                                                                 |
| ----------------- | -------------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| Harness           | `harness.stuck_run`        | critical          | a run is still "running" 15 min after its lease expired, or was reclaimed twice            |
| Harness           | `harness.failures`         | serious           | 3+ failed runs of one agent in 24 h                                                        |
| Harness           | `scheduler.heartbeat`      | critical          | no scheduler tick for 5+ min (checked on read)                                             |
| Human-in-the-loop | `hitl.overdue`             | warning → serious | a request is open past 48 h (serious past 120 h)                                           |
| Human-in-the-loop | `hitl.queued_work_blocked` | warning → serious | a Hiring desk request has been queued behind a busy agent for over 4 h (serious past 24 h) |
| Human-in-the-loop | `hitl.decline_rate`        | warning           | more than half of 6+ requests declined in 7 days                                           |
| Tools             | `tools.error_rate`         | serious           | more than 20% of 10+ tool calls failed in 24 h                                             |
| Tools             | `tools.slow_steps`         | warning           | 3+ tool steps over 60 s each in 24 h (perf plan Phase 7)                                   |
| AI skills         | `skills.ai_errors`         | serious           | more than 20% of 5+ AI requests in runs failed in 24 h                                     |
| AI skills         | `skills.latency`           | warning           | AI p95 above 60 s over 24 h                                                                |
| Budget            | `budget.paused`            | warning           | runs paused at the monthly token budget                                                    |
| Definition        | `definition.churn`         | warning           | definition changed under 3+ running runs in 7 days                                         |
| Audit             | `audit.gap`                | critical          | a write / external tool call has no audit entry                                            |
| Orchestrator      | `orchestrator.events`      | serious           | lifecycle events failed, or pending 15+ min                                                |

| Tools | `tools.injection` | warning → serious | a tool result carrying third-party text looked like instructions to the model (serious from 3 in 24 h) |

Evals are enforced before deployment (CI), not at runtime.

**Injection tripwire.** Third-party text still reaches the model only fenced
by `untrusted()`; on top of that, every untrusted tool result is scanned for
instruction-like patterns (and the extraction pipeline's own injection flag).
A match marks the step (`agent_steps.injection_suspected`), writes an
`agent.injection.suspected` audit entry and feeds `tools.injection`. It never
changes what the model sees.

**Alert channels.** Besides the bell, a newly opened serious or critical issue
is pushed once: e-mail to the owner, HR heads and CBOs (on by default) and,
optionally, a webhook signed with HMAC-SHA256 (`X-ATSAgent-Signature`)
configured in Agent settings → Trace export and alerts. Each push is audited
(`agent.issue.alerted`, with the channels used).

### 9.4 Rules

- **Redaction first:** traces and logs carry ids and short redacted
  summaries, never full CV, document or email text; full payloads stay in
  their source tables under existing access rules.
- **Tenant-scoped:** org views only ever query their own `org_id`; the
  platform console aggregates without exposing tenant content.
- **Vendor-neutral:** model / vendor names appear only in the platform console
  and the org's own AI settings, as today.
- **Retention:** step payload detail kept for a fixed window (see §12),
  metrics and audit kept long-term.
- **Portable:** the logger and span model follow OpenTelemetry conventions.
  An organisation can switch on trace export (Phase 5): each finished run is
  posted as one OTLP/HTTP JSON trace (run root span, one child span per step)
  to its own collector through `safeFetch`, with header values encrypted at
  rest. Spans carry ids, kinds, tool names, statuses, token counts and timings
  — no goals, prompts, payloads or model names. Failed exports back off for
  10 minutes; runs older than 7 days are not back-filled.

---

### 9.4 Cost per candidate

Every AI request records the role / candidate it was made for
(`ai_usage_events.requisition_id`, `application_id`, `candidate_id`; set by
an attribution scope around candidate work — scoring, agent tools that name a
candidate, screening kits, assessment grading — and backfilled for CV reads
once the candidate is saved; pre-onboarding document reads carry the
application and candidate). `hiring-cost.server.ts` splits a role's spend
into shared work (requisition, JD, publishing, sourcing, desk) and each
candidate's direct cost by hiring stage (CV, matching, screening, interviews,
evaluation, offer, pre-onboarding — including every request of an agent run
whose subject is their application), and reports cost per hire = role total
÷ hires. Money only at the organisation's own token prices.

**Money.** Each request is priced by the model it ran on and the day it ran:
the organisation's own rates (`agent_cost_rates`) when set, else the model's
published list price (`src/server/ai-pricing.ts` — only prices read from the
provider's own pricing page, with source and date; a model with no price on
file is reported as unpriced tokens, never guessed). Web-search grounding is
counted separately (billed per 1,000 beyond the provider's monthly
allowance). The model and vendor are named only on the organisation's AI
model settings, which also show the price on file.

**Across the organisation** (`/hiring-cost`, HR head / CBO / owner): spend
for the last 3, 6 or 12 months; cost per hire (spend ÷ offers accepted in the
period, and per month); spend not tied to a role; every role (spend, shared,
average per candidate, per hire); candidate spend by hiring stage; and
candidate spend by outcome — hired, not hired, still in progress — so a high
share on people not hired shows that screening or interviews reach too many.

### 9.5 When things do not go to plan

- A role closed, rejected or put **on hold** starts no agent; closing or
  pausing stops running agents, withdraws open interview-time links and tells
  the thread what a person must still settle (booked rounds, open offers,
  people in the pipeline). On hold pauses the thread; agents resume once the
  role is approved again.
- A rejected candidate is told kindly and finally (stage email, never the
  internal reason), subject to the organisation's stage-email switch.
- Assessments not completed within 14 days close on the daily sweep and the
  thread is told.
- Under the **immediate** verdict policy the round's verdict moves the
  candidate and the Evaluation agent only debriefs.
- A gate the person declines records their decision (and reason) even when
  the record's own event closed the task first.

## 10. Phased delivery

Each phase ships end-to-end and keeps the app working without agents.

**Phase 0 — Foundations**

- `aiAgentStep` with tool calling for OpenAI, Anthropic, Google; ledger slugs
- `agent_*` tables (migration `0024`), runtime worker + `/api/public/agent-tick`
- tool registry skeleton + agent identity in `audit_log`
- `agent_policies` + Agents settings page (default `suggest`)
- Decisions inbox (gate / approval / clarification cards)
- observability foundation (§9): structured logger with trace ids, run/step
  traces, agent metrics, org agent-activity view
- eval harness (§11) with fixtures from `scripts/local-e2e/` and `test_data/`

**Phase 1 — Requisition → JD → publish**

- `agent_events` emitted from requisition/JD transitions; orchestrator v1
- Requisition, JD and Publishing agents; approval briefs + SLA chasing
- Copilot "open a role" → plan → confirm

**Phase 2 — Intake → match → screen**

- Intake & matching agent (wraps autoscore; proposed rejections in bulk)
- Screening agent (wraps screening-prep; assessment sending via approval)
- Follow-up agent for unanswered candidates

**Phase 3 — Interviews → evaluation**

- Interview coordinator (panel, slots, invites, reminders, scorecard chasing)
- Evaluation agent (debrief, recommendation, bias check)

**Phase 4 — Offer → pre-onboarding → release**

- Offer agent (band-aware proposal, letter, approval brief)
- Pre-onboarding & release agent (documents, cross-checks, release prep)

**Phase 5 — Hardening and scale** ✅

- autonomy recommendations per org and agent from measured approval / edit
  rates (§5.2), applied by a person; "act and notify" now actually notifies
- platform agent console (`/platform-agents`): throughput, failure rate,
  run and model-turn p50 / p95, tokens per run, tool error and edit rates per
  agent, per model and per organisation — the evidence for cost and latency
  tuning (no automatic tuning knobs were added)
- dry-run replay of any finished run with a tool-sequence comparison (§11)
- alerting: `tools.injection` rule, e-mail and signed-webhook alert channels
  on top of the existing stuck-run, failure, budget and error-rate rules
- optional OpenTelemetry trace export to the org's own collector (§9.4)

**Phase 6 — Conversational hiring desk and voice agent** (planned, §13)

- one chat thread per hiring need with follow-up questions, similar-role
  cards, JD reuse and a ranked candidate list
- in-house voice agent for screening, scheduling, pre-offer, document and
  pre-joining calls, with consent, calling window and opt-out
- acceptance links, no-show risk, HRMS handoff on joining, closure mails,
  and a "75% autonomous" preset

---

## 11. Evaluation and quality

- **Golden scenarios** per agent (fixture org, requisitions, CVs incl.
  prompt-injection samples) run in CI against a recorded or test key; assert
  tool sequences, gate compliance and output schemas.
- **Gate compliance tests**: for every gate, prove an agent run cannot cross
  it (role check, session check, transition table).
- **Human-edit rate** per agent and template (how often people change or
  reject what the agent proposed) is the main quality metric and the input
  for raising autonomy.
- **Replay** ✅: any finished live run can be re-executed as a **dry run**
  under the agent's current definition and the org's current model settings
  (HR head / CBO / owner). Read tools run with the requester's permissions;
  write, external and human-in-the-loop steps are simulated (status
  `simulated`, nothing executed, nobody asked, no tasks opened), so a replay
  runs even while the agent is switched off. The comparison aligns the two
  tool sequences and shows outcome, steps, tokens and duration side by side.
  Replays never count as real work for the orchestrator or the failure rule.
  Choosing a different model per replay and a separate sandbox organisation
  are not built.

---

## 12. Open questions

1. Which org pilots Phase 1, and what are its approver SLAs?
2. Default rejection rules that may be automated (e.g. missing work
   authorisation, notice period above `maxNoticePeriodDays`) — or none?
3. Should agents run 24×7 or only within the org's working hours for
   candidate-facing actions?
4. Budget policy: per-org monthly agent token cap and what happens at the cap
   (pause vs degrade to `suggest`).
5. Data retention for `agent_steps` (they contain redacted CV-derived text).

---

## 13. Phase 6 — conversational hiring desk and voice agent (plan)

Status: **6a built; 6b–6e planned.** Target: about **75% of the hiring steps run
without a person**; people keep the decisions that commit the organisation.

### 13.1 The experience

A TA member opens the **Hiring desk** (one chat thread per hiring need) and
types: _"Hey, I need a candidate for Full stack, Chennai."_ From there:

| #   | Step                                                                                                                                                                    | Who                                   | Built today?                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| 1   | Follow-up questions until the need is complete: experience, openings, must-have skills, budget, notice period, employment type, urgency                                 | Hiring desk agent                     | partly — Copilot asks only when ambiguous            |
| 2   | Check similar requisitions and open roles; show them as cards ("REQ-104 is open for this — use it?")                                                                    | Requisition agent                     | search yes, cards in chat no                         |
| 3   | Existing role → reuse its approved JD. New role → requisition approval chain, then draft the JD                                                                         | Requisition + JD agents               | yes, except the reuse path                           |
| 4   | **Checkpoint — approve a new JD** (department head)                                                                                                                     | person                                | yes                                                  |
| 5   | Search the talent pool (then careers inbox / boards if thin), score, rank; post the ranked list in the thread                                                           | Intake & matching agent               | scoring yes, list in chat no                         |
| 6   | User picks candidates or says _"talk to the first 5"_ (**checkpoint until trusted**)                                                                                    | person → agent                        | new                                                  |
| 7   | Build the screening questions per candidate                                                                                                                             | Screening agent                       | yes                                                  |
| 8   | **Screening call**: the voice agent phones each candidate, asks the questions, records the answers                                                                      | Voice agent (in-house)                | new — integration                                    |
| 9   | Grade every answer 0-100 with red flags from the call transcript                                                                                                        | Screening agent                       | **yes** (`screening_grade` from a transcript)        |
| 10  | Consolidated screening report (responded / not reached / opted out, scores, proceed / hold) emailed to the user and posted in the thread (**checkpoint until trusted**) | Screening agent → person              | partly — per-candidate notes only                    |
| 11  | **Scheduling call**: find panel slots, the voice agent offers 2-3 to the candidate, books the chosen one, sends invites                                                 | Interview coordinator + voice agent   | slots / booking / invite yes; call new               |
| 12  | After the interview: chase panel feedback, consolidate, recommend select / reject / hold with a bias check                                                              | Evaluation agent                      | yes                                                  |
| 13  | **Checkpoint — hiring decision** (hiring manager, one click)                                                                                                            | person                                | yes                                                  |
| 14  | **Pre-offer call**: confirm expected CTC, notice period, joining date, competing offers                                                                                 | Voice agent                           | new                                                  |
| 15  | Draft the offer inside the band, parity check, letter; **checkpoint — offer approval** (HR head → CBO)                                                                  | Offer agent → people                  | yes                                                  |
| 16  | Pre-onboarding: document checklist, extraction, cross-checks; document-chasing calls; HR validation (**checkpoint until trusted**)                                      | Pre-onboarding agent + voice → person | yes except calls                                     |
| 17  | **Checkpoint — offer release** (HR head)                                                                                                                                | person                                | yes                                                  |
| 18  | Acceptance: accept / decline link in the offer mail recorded on the offer                                                                                               | candidate                             | statuses exist, recorded by hand                     |
| 19  | Pre-joining: check-in call or mail weekly until joining; no-show risk raised when the candidate goes silent or mentions another offer                                   | Follow-up agent + voice               | new                                                  |
| 20  | Joining: mark joined, hand the new hire to the HRMS; closure mails to rejected / on-hold candidates, who stay in the talent pool                                        | Pre-onboarding agent                  | joined status yes; HRMS create and closure mails new |

**Autonomy arithmetic.** 20 steps; 4 always need a person (new JD, hiring
decision, offer approval, offer release) and 3 only until the measured
recommendations (§5.2) say they can go (candidate pick, screening report,
document validation). Day one ≈ 65% automated; with the three trusted ≈ 80%;
the target of 75% is reached as soon as two of the three are delegated.

### 13.2 Hiring desk (conversational front door)

- New table `hiring_conversations` (org, requester, status, linked
  requisition) and `hiring_messages` (role, text, structured card payload).
  One thread per hiring need; every agent working on that need posts its
  results into the thread as **cards**: similar roles, JD for approval, ranked
  candidates, screening report, booked interviews, debrief, offer status.
- **Slot filling** with a fixed schema (role, location, experience range,
  openings, must-have / nice-to-have skills, budget, notice, employment type,
  urgency). The agent asks only for missing slots, one short question at a
  time, and offers defaults from similar requisitions.
- **Commands in plain language** map to tools with the same autonomy rules:
  "talk to the first 5", "skip candidate 3", "schedule all who passed",
  "hold this role". Each becomes a proposed action under `suggest` and runs
  directly above it.
- Cards carry the same approve / edit / decline buttons as the Decisions
  inbox (same `agent_tasks`), so a decision made in the thread, the inbox or
  the regular pages is one decision.
- **Reading the thread (clarity pass):** the latest 20 messages show, older
  ones fold under "Show earlier", and a request still waiting for a person is
  always shown; the journey panel's "waiting for you" jumps to it. Action
  cards a later step overtook fold with the reason (an older ranked list; a
  "bring candidates in" once candidates arrived or an offer is in play);
  ranked lists offer screening only for candidates still at screening. Agent
  text is kept whole (clipped only at a paragraph, beyond 12,000 characters)
  and long messages fold behind "Show more". Every agent and desk message is
  tidied when the thread is read, so older messages read like new ones: ids
  and the labels left empty without them, internal tool and field names,
  true/false flags, "(s)" plurals, and UTC times (shown in the organisation's
  time zone). The shared agent rules ask for plain language and local times;
  interview tools return `slotsLocal` / `atLocal` / `expiresLocal`. "New
  applicants" skips desk uploads and people already in a ranked list; the JD
  agent's recap is not posted after the desk announced the approval; a
  re-score posts what changed (score moves, flags no longer raised) so
  earlier messages read as out of date. A job board counts as connected only
  with saved credentials (not the set-up placeholder row).

- **Deleting a chat (migration 0040):** a dustbin in the thread header while
  the chat is still gathering details (its starter, or the HR head / CBO /
  owner) or has only an unused draft requisition (HR head / CBO / owner, with
  a reason — the draft is deleted with it, under the same rule as the
  Requisitions page). Anything in approval or later is rejected or closed
  instead, so its trail stays. Deleting hides the chat at once, stops its
  agent runs and is audited (`desk.thread_deleted`); an owner can restore it
  for 30 days ("Recently deleted", `desk.thread_restored` — a deleted draft
  is not brought back); then the scheduler's sweep purges it
  (`desk.thread_purged`): its messages go, agent runs keep their record with
  the link cleared.

- **Changing a requisition in approval (Requisition 1.3.0, migration
  `0041`):** a requisition with an approver can be **sent back for changes**
  (not declined) — by the current approver, the person who raised it, or the
  HR head / CBO — from its approval card ("Send back for changes") or by
  asking in the chat ("i need 25% for social"). It returns to draft with the
  change on the approval trail (`requisition.sent_back`); approvals so far no
  longer count; the waiting Requisition agent is told the exact change,
  applies it (weights rebalanced to 100, before / after stated) and
  resubmits — never unchanged. "Decline" stays final. **Scoring weights**
  total 100, are locked in approval and once closed, are changed on a draft by
  its raiser or HR leadership and on an approved role by HR leadership only,
  and every change is audited with before and after
  (`requisition.weights_changed`). **Work mode** (onsite / hybrid / remote) is
  a required desk detail after location, kept on the requisition and shown
  with the location in the JD and job posts ("Chennai (Hybrid)"). Buttons
  pressed in the thread appear as the person's message.

### 13.3 Voice agent integration (in-house)

The organisation's in-house voice agent owns telephony and speech-to-speech;
ATSAgent owns **what** to ask, **when** calls are allowed, and **what happens
with the result**. The integration is an adapter so the in-house API can be
plugged in without changing agents.

**Contract the app needs** (to be mapped onto the in-house API when it
arrives):

| Direction   | Call                                                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| app → voice | `start_call` { call id, phone (E.164), candidate first name, language, purpose: screening / scheduling / pre_offer / documents / check_in, opening script, questions or slot options, max duration, callback URL } |
| app → voice | `cancel_call` { call id }                                                                                                                                                                                          |
| voice → app | webhook events: `ringing`, `answered`, `no_answer`, `busy`, `voicemail`, `opted_out`, `asked_for_human`, `completed`, `failed` — signed (HMAC-SHA256 over the raw body) and replay-protected                       |
| voice → app | on `completed`: transcript (speaker-tagged), per-question answers where the agent split them, chosen slot / confirmed values, recording reference, duration                                                        |

**Built in ATSAgent:**

- `voice_calls` table: purpose, candidate, application, requisition, run,
  status, attempt, scheduled_for, started / ended, duration, outcome,
  transcript (redacted copy for agents; full text under existing candidate
  access rules), recording reference, consent captured, opt-out.
- Agent tools (all `external`, so the autonomy dial applies):
  `place_screening_call`, `place_scheduling_call`, `place_pre_offer_call`,
  `place_document_call`, `place_check_in_call`. A run waits on the call like
  it waits on a person (a `call` pending item), and resumes on the webhook.
- Webhook route `/api/public/voice/<token>`: per-org delivery token
  (encrypted, hashed lookup) plus signature check, rate-limited, stored first
  and processed idempotently — the job-board webhook precedent.
- Outbound requests through `safeFetch`; the API key encrypted at rest;
  configured on Integrations → Voice agent with a test-call button.
- Call results feed existing skills: screening transcript → `screening_grade`;
  scheduling outcome → `scheduleInterviewCore`; pre-offer values → the
  application's expected CTC / notice / joining date read by the Offer agent.
- Transcripts reach models only through `untrusted()` (they are candidate
  speech) and are scanned by the injection tripwire.

**Calling rules (defaults, configurable per org in Agent settings):**

- Window **10:00–19:00 IST, Monday–Saturday**, never on org holidays; calls
  outside the window are queued, not placed.
- **3 attempts** at least 4 hours apart, then a mail asking the candidate to
  pick a time; `no_answer` never counts as a decline.
- Opening line discloses an automated call from the organisation, that it is
  recorded for hiring purposes, and asks whether now is a good time; the
  candidate can opt out or ask for a human at any point (**DPDP Act**
  consent). Opt-out sets a do-not-call flag on the candidate; asking for a
  human opens a task for the recruiter.
- Language: English by default; Tamil / Hindi if the in-house agent supports
  them and the candidate prefers.
- Hard caps per org per day and per candidate per week.

### 13.4 Other new pieces

- **JD reuse:** when the need matches an open or recently closed role with an
  approved JD, the JD agent proposes reuse (skip drafting and the JD gate) and
  only drafts when the user says the role is new.
- **Screening report:** one report per batch — who answered, scores per
  question, red flags, recommendation — as a card, an email to the requester
  and a `screening_review` gate (approve = move the "proceed" candidates on).
- **Acceptance:** signed accept / decline links in the offer-release mail
  record the outcome on the offer and the application stage.
- **Pre-joining and no-show risk:** weekly check-in (call or mail) until the
  joining date; risk raised on silence, a mentioned counter-offer or a moved
  date; a new health signal for HR.
- **HRMS handoff:** on joining, create the employee in the connected HRMS
  (outbound — today's sync only reads employees).
- **Closure:** rejected and on-hold candidates get pre-approvable closure
  mails and stay in the talent pool with the reason.
- **"75% autonomous" preset** in Agent settings: one click sets every agent
  to the levels and pre-approved templates above; the measured
  recommendations still decide when the three trust checkpoints go.

- **Supply after publishing (built):**
  - _Arrivals:_ applications from every channel (apply page, careers inbox,
    board webhooks / board sync, IJP, uploads) are picked up by the scheduler
    sweep — any unscored applicant from the last 2 hours starts an Intake &
    matching run for its role (at most one per role every 10 minutes), and the
    role's desk thread gets "N new applicant(s): 2 via careers inbox — …" once
    (cut-off: the thread's last announcement; agent-added people excluded).
  - _Sourcing agent (`sourcing`, v1.0.0, owner HR head, risk medium):_ started
    by the sweep for approved roles with an approved JD that are **starving**
    (`SOURCING` in `sourcing.server.ts`: live ≥ 3 days with < 5 applicants in
    7 days, or fewer than 3 shortlisted per opening, or not published at all),
    at most once a day per role, or from the desk ("Ask the Sourcing agent").
    Tools: `get_role_traction`, `list_publish_channels`, `search_talent_pool`,
    `add_to_pipeline`, `find_past_candidates` (did well for another role —
    shortlisted, interviewed, reserve, declined an offer — consented, not an
    employee, not in this pipeline, not invited for it in 30 days) and
    `invite_to_apply` (`external`, template `role_invite`, pre-approvable;
    emails the apply link — nobody is added without applying). It never
    scores, moves, rejects or publishes; it recommends. Health rule
    `sourcing.no_supply`: 2+ fruitless runs on a role in 7 days.
  - _Distribution agent (`distribution`, v1.0.1, owner HR head, risk medium):_
    advertises approved roles across the 14 job portals by the route each
    allows (`docs/job-distribution-research.md`) and makes sure what they
    send back reaches the role. Started when a role's JD is approved (only
    where the organisation switched it on — no "agent is off" note), from the
    desk ("Advertise on job portals") or by the Copilot (1.2.2), plus a daily
    check per organisation. Tools: `get_role_channels`, `request_feed_listing`
    (`external`, template `job_board:<jooble|adzuna|jora>`, approver HR head —
    pre-approvable per feed for an Autonomous agent; refused for client hires,
    repeats and unapproved roles before anyone is asked), `check_cv_inflow`,
    `list_role_limited_cvs`, `request_role_limited_cv_erasure` (`external`,
    no template, approver HR head — always asks, even at Autonomous; erases
    only what is still due; audit keeps counts, never names), `list_members`,
    `remind_member`. It never logs into or scrapes a portal and never records
    a hand posting — it reminds the person with the role's ready text.
    Careers-inbox mail is credited to the portal that sent it (sender domain).
    **Role-limited CVs** (migration `0045` `candidates.pool_use`): a CV a
    portal handed over whose terms limit it to its role (Naukri, Internshala,
    Job Hai) is never added to another role (`assertReusable` in
    `addApplicationsCore`, attach and referrals), searched, matched, invited
    or shown through a consortium share (`sharedFrom`); 30 days after its
    roles are over (closed, or turned down / withdrawn; never if hired) the
    agent asks the HR head to erase it. Candidates who apply on our own apply
    page are not limited, whatever link they followed. Health rules
    `distribution.quiet_listing` (live 14+ days, no CV from it; agent on) and
    `distribution.role_limited_retention` (serious: 7+ days past erasure).
  - _New CV → open roles:_ someone who joins the pool without a role (an
    inbox mail that named no role, an upload, a capture, an HRMS import) is
    checked once by the scheduler (`pool-match.server.ts`, migration `0032`
    `candidates.role_match_checked_at`) against every approved role with an
    approved JD, with the pool search's evidence ranking (≥ 75% of must-haves
    or equivalents, inside the experience band; employees and hired people
    excluded; CVs from the last 7 days only). A match joins that role's
    pipeline as `pool_match` (audited `pool.matched_to_role`, at most 5 per
    role per sweep), is scored by Intake & matching within minutes and is
    announced in the desk thread. Runs for organisations that switched the
    Sourcing agent on; pool matches do not count as channel traction.
  - _Desk:_ when a JD is approved the thread lists what happens next (Intake,
    Publishing, Sourcing — on / switched off, with **Switch on and start** for
    HR head / CBO / owner, audited); when a later JD version is approved and
    candidates were scored against an earlier one, **Re-score** replaces their
    scores (audited `desk.candidates_rescored`; stages are not changed).

### 13.5 Observability additions

- Voice: calls placed / answered / completed / opted out / asked for human,
  average duration, per purpose; new health rules `voice.failure_rate`
  (provider errors), `voice.opt_out_spike` and `voice.window_breach` (should
  never fire).
- Funnel per hiring need: time to shortlist, to first call, to interview, to
  offer, to joining — on the thread and on the observability page.

### 13.6 Delivery slices

| Slice | Scope                                                                                                      | Depends on         |
| ----- | ---------------------------------------------------------------------------------------------------------- | ------------------ |
| 6a ✅ | Hiring desk thread, slot filling, similar-role cards, JD reuse, ranked list in chat, "talk to the first N" | —                  |
| 6b    | Voice adapter, `voice_calls`, webhook, calling rules and consent, screening calls → grading → report gate  | in-house voice API |
| 6c    | Scheduling calls (slot offer and booking)                                                                  | 6b                 |
| 6d    | Pre-offer and document calls, acceptance links, pre-joining check-ins, no-show risk, closure mails         | 6b                 |
| 6e    | HRMS create on joining, "75% autonomous" preset, voice observability and health rules, evals               | 6a–6d              |

6b starts when the voice API documentation arrives (a mock voice provider
lets 6b's agent side be built and tested first).

**6a as built.** `/desk` (Hiring desk): threads in `hiring_conversations` /
`hiring_messages` (migration `0030`); `agent_runs.conversation_id` links every
run working for the thread — set explicitly by the desk or resolved from the
run's requisition (or the application's requisition) — so results, requests
for a person (with Approve / Decline / Answer on the card) and the ranked list
after matching are posted into it. The model (`hiring_desk` ledger slug)
only extracts details, commands and the wording of the next question; the
desk decides in code. A new role is created as a draft **by the person**
(`desk.requisition_created`) and handed to the Requisition agent; JD reuse is
the person's explicit choice, applied when the new requisition is approved
(`jd.reused`, then the normal `jd.approved` event). After a thread's JD is
approved the Intake & matching agent ranks candidates; "talk to the first N"
or ticked candidates start the Screening agent (`desk.candidates_selected`).
Visible to the thread's creator and HR leadership.

When the person delegates a detail ("as per market", "you decide"), the model
returns a `research` command and the desk calls the research gateway
(`role_research` slug) for skills / experience / pay; the result is a proposal
card labelled live web research (grounded, with http(s) sources only) or an
estimate. `accept` ("ok", **Use these**) merges it into the slots; editing
those details in words supersedes it so a later "ok" cannot overwrite them.
The reply may never promise an action the code is not taking. Every desk
question carries a "How I read that" card (understood / still missing / next),
derived in code from the slot diff, not from the model.

Person → agent through the desk: open requests of the thread's runs are in the
desk prompt; a `feedback` command decides the newest approval as
`rejected` with `{changes: true, reason}` (or answers a clarification) via
`resolveTask` — the same role checks as the card — and re-queues the run. The
runtime hands the agent "asked for changes: …, revise and ask again", so the
revised proposal is a new request; the card shows **Changes requested**.
Gates are never approved from chat; the one exception to deciding them there
is a JD gate sent back for changes (`requestJdChangesCore`, non-terminal,
role-checked). `feedback.template` is checked against the org's JD templates
before anything is sent; `submit_jd_version.templateName` makes the JD agent use
it. Budget pauses show used / limit in the journey; raising the budget (desk
or Agent settings) clears the parked runs' lease so they re-check at once.
Every decision the runtime hands back to a model (other than an approved
tool call, which its tool step records) is written as a `decision` step —
input: the task, decider and response; output: the exact text the agent was
told — so the run trail explains the agent's next move. When the agent
re-proposes a request whose predecessor had changes requested, the desk card
carries `revision` (the reason and an argument-level before → after diff).

### 13.7 Assumptions to confirm

1. A brand-new role still goes through the requisition approval chain
   (department head → HR → CBO); only reuse of an existing approved role
   skips it.
2. Sourcing order: talent pool first; careers inbox and job boards when fewer
   than 10 candidates score above the shortlist threshold.
3. Calling window, attempts, caps and languages as in §13.3.
4. The in-house voice agent can return a speaker-tagged transcript and accept
   a question list and slot options per call; if it can only return audio,
   the existing `audio_transcribe` skill is used.
5. Recordings stay with the in-house voice platform; ATSAgent stores only a
   reference and the transcript.

---

## 14. Training data for a dedicated HR model

The long-term goal is an HR model of our own that can think and act, replacing
the general-purpose LLMs used today. Everything such a model needs to learn
this work is captured as the work happens, in PostgreSQL (migration `0036`).

### 14.1 What is captured

| Table                                   | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Training use                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `training_inferences`                   | Every model call through the gateway (`aiJson`, `aiResearchJson`, `aiAgentStep`): system prompt, prompt or full message history, tools offered (JSON Schema), required output schema, output or text + tool calls, stop reason, grounding, model, tokens, latency, status / error, request hash; linked to the agent run, role, application, candidate and its ledger rows. Images and PDFs are described (type, size, SHA-256), not copied — the files stay in object storage. | SFT / distillation from the current teacher model; tool-use and structured-output training |
| `agent_runs` / `agent_steps` (existing) | Goal, agent type, definition version and hash, every step, tool input and output                                                                                                                                                                                                                                                                                                                                                                                                | Trajectories for agentic training                                                          |
| `training_feedback`                     | Judgements on AI work: task decisions (`approved`, `edited` with the corrected arguments, `rejected` with reason, `changes_requested`), clarification answers, HR verifying or rejecting an AI document read, interview scorecards (set against the AI match score), approver send-backs of offers, the candidate's answer to an offer, final outcomes (hired, joined, rejected, withdrawn, declined, no-show), reviewer annotations (rating, label, corrected output)          | Preference pairs (DPO / RLHF), reward signals, outcome-based evaluation                    |
| `training_eval_results`                 | Each eval scenario: agent version and hash, mode (scripted / live), checks, verdict, transcript                                                                                                                                                                                                                                                                                                                                                                                 | Regression and benchmark sets                                                              |

Each judgement links to the model call it judges (`inference_id`): the run's
last call before the task, or the latest call of the relevant feature for the
candidate (document read, match score, offer). Timestamps compare at the end
of the millisecond (Postgres keeps microseconds, JavaScript milliseconds).

### 14.2 Governance

- **Consent:** off per organisation until an owner agrees (Organisation →
  Model training data); consent and withdrawal are audited. Using a
  customer's candidate data to train a model is a separate purpose that needs
  that customer's agreement (DPDP Act 2023, GDPR).
- **Never in the way:** capture failures are logged and swallowed.
- **Erasure:** rows cascade with their organisation and candidate (every row
  tied to an application also names its candidate); owners can delete
  everything kept; rows older than the retention period (default 730 days)
  are deleted daily.
- **Export:** `scripts/training-export.ts --org <id> --out <dir>` writes
  `sft.jsonl`, `preferences.jsonl`, `trajectories.jsonl`, `feedback.jsonl`,
  `evals.jsonl` and `manifest.json`; it refuses organisations without consent,
  pseudonymises the organisation's candidates and members (stable tokens) and
  masks other emails and phones, and is audited. Free-text pseudonymisation is
  best effort — review a sample before data leaves the environment.
- **Annotation:** `annotateInference` (HR head, CBO, owner) adds a rating,
  label and corrected output to a kept call; refused when capture is off.

### 14.3 Not yet captured

- An annotation UI (the API exists).
- Copilot and hiring-desk chat turns made outside the gateway, if any are
  added — every AI call must go through the gateway (AGENTS.md).

## Appendix A — Inventory at a glance

Phases: P0 foundations · P1 requisition→JD→publish · P2 intake→match→screen ·
P3 interviews→evaluation · P4 offer→pre-onboarding→release · P5 hardening ·
P6 hiring desk + voice (planned).

### A.1 Agents

| #   | Agent                          | Starts when                                           | What it does                                                                                                               | Always needs a person for                                    | Phase |
| --- | ------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----- |
| 1   | Orchestrator (plain code)      | any domain event                                      | works out where each requisition is and starts the right agent                                                             | — (routes work only)                                         | P0/P1 |
| 2   | Copilot (chat front door)      | a person types a request                              | turns it into a plan, shows it, hands it to the orchestrator once confirmed                                                | confirming the plan                                          | P1    |
| 3   | Requisition agent              | hiring request (chat, form, HRMS replacement)         | fills the requisition, skills, weights, pay band with evidence; approval brief; chases approvers                           | DH / HR head / CBO approvals                                 | P1    |
| 4   | JD agent                       | requisition approved without JD, or changes requested | drafts from templates, dedupes, revises on feedback                                                                        | DH JD approval                                               | P1    |
| 5   | Publishing agent               | requisition + JD approved                             | job-card QA, LinkedIn / board copy, posts to boards and IJP                                                                | first external post (unless whitelisted)                     | P1    |
| 6   | Intake & matching agent        | new application                                       | parse, dedupe, verify, score, shortlist; searches talent pool when funnel is thin                                          | rejections (proposed, confirmed in bulk)                     | P2    |
| 7   | Screening agent                | candidate shortlisted                                 | screening kit, assessment, grading, proceed / hold summary                                                                 | sending assessment (unless whitelisted)                      | P2    |
| 8   | Interview coordinator          | screening "proceed" / round done                      | panel, slots, Meet / Teams / Zoom, candidate invite, scorecard chasing                                                     | candidate invite (unless whitelisted)                        | P3    |
| 9   | Evaluation agent               | all scorecards in for a round                         | debrief, disagreements, select / hold / reject recommendation, bias check                                                  | hiring decision (hiring manager)                             | P3    |
| 10  | Offer agent                    | selection confirmed                                   | pay within band, offer draft and letter, approval brief                                                                    | HR head and CBO offer approvals                              | P4    |
| 11  | Pre-onboarding & release agent | offer approved                                        | requests and cross-checks documents, prepares release                                                                      | document validation and release (HR head)                    | P4    |
| 12  | Follow-up agent                | anything past its deadline                            | nudges approvers / interviewers, drafts candidate follow-ups                                                               | candidate messages (unless whitelisted)                      | P2    |
| 13  | Sourcing agent                 | approved role starving for applicants                 | supply by channel, tops up from the talent pool, invites strong past candidates, recommends                                | invitations (unless whitelisted)                             | P6    |
| 14  | Distribution agent             | role + JD approved; daily check                       | lists roles on job feeds, reminds people to post where no integration exists, chases quiet portals, credits CVs to portals | feed listings (unless whitelisted); erasing role-limited CVs | P6    |

### A.2 Tools

Read tools always run; write and external tools follow the org's autonomy
dial.

| Area        | Tools                                                                                                                                         | Type             | Built on                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------- |
| Requisition | `get_requisition`, `draft_requisition`, `submit_requisition_for_approval`, `suggest_weights`, `research_compensation`, `find_similar_roles`   | read / write     | `requisitions.functions.ts`, `market.server.ts`                 |
| JD          | `generate_jd`, `revise_jd`, `submit_jd`, `dedupe_jd`, `get_template`                                                                          | write            | `saveJobDescription`, `jd-dedupe.ts`                            |
| Publishing  | `draft_linkedin_post`, `publish_to_board`, `enable_ijp`, `job_card_qa`                                                                        | external         | `src/server/boards/`, `setRequisitionIjp`                       |
| Pipeline    | `list_applications`, `get_candidate`, `score_candidate`, `verify_claims`, `move_stage` (no reject), `propose_rejection`, `search_talent_pool` | read / write     | `autoscore.server.ts`, `lifecycle.ts`, `stage-events.server.ts` |
| Screening   | `build_screening_kit`, `grade_screening`, `send_assessment`                                                                                   | write / external | `screening-prep.server.ts`, `screening.*`                       |
| Interviews  | `find_slots`, `schedule_interview`, `remind_interviewer`, `summarise_scorecards`                                                              | write / external | `interviews.functions.ts`                                       |
| Offer       | `draft_offer`, `generate_offer_letter`, `submit_offer`, `onboarding_readiness`, `request_documents`, `propose_release`                        | write / external | `offers.functions.ts`, `onboarding.*`                           |
| Comms       | `draft_candidate_email`, `send_candidate_email` (outbox), `notify_member`                                                                     | external         | `email-outbox.server.ts`                                        |
| HITL        | `request_approval`, `ask_human`, `handoff`                                                                                                    | —                | new: `agent_tasks`                                              |
| Control     | `start_agent`, `pause_run`, `explain_run` (Copilot only)                                                                                      | write            | new: runtime                                                    |

### A.3 Skills (shared AI capabilities)

| Skill                                 | Used by                          | Status                                                       |
| ------------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| CV parsing                            | Intake                           | exists (`resume_parse`)                                      |
| JD writing / import / parsing         | JD agent                         | exists (`jd_generate`, `jd_import`, `jd_parse`)              |
| Scoring-weight suggestion             | Requisition                      | exists (`weight_suggest`)                                    |
| Explainable JD↔CV scoring             | Intake & matching                | exists (`candidate_score`)                                   |
| Claim and social-signal verification  | Intake & matching                | exists (`claim_verify`, `linkedin_signal`, `writing_signal`) |
| Market pay research with citations    | Requisition, Offer               | exists (`market_benchmark`, `salary_research`)               |
| Screening kit + grading               | Screening                        | exists (`screening_kit`, `screening_grade`)                  |
| Audio transcription                   | Screening                        | exists (`audio_transcribe`)                                  |
| Assessment generation + scoring       | Screening                        | exists (`assessment_generate`, `assessment_score`)           |
| LinkedIn copy + job-card check        | Publishing                       | exists (`linkedin_post`, `jobcard_qa`)                       |
| Offer letter drafting                 | Offer                            | exists (`offer_letter`)                                      |
| Document extraction                   | Pre-onboarding                   | exists (`doc_extract`)                                       |
| Approval brief (why, evidence, risks) | Requisition, Offer               | new                                                          |
| Interview debrief + recommendation    | Evaluation                       | new                                                          |
| Bias / fairness check                 | Evaluation                       | new (from `scripts/bias-report.ts`)                          |
| Candidate message drafting            | Follow-up, Interviews, Screening | new                                                          |
| Plan from chat request                | Copilot                          | new                                                          |

### A.4 Harness (P0)

| Component                            | What it is                                                                   | Notes                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Gateway tool calling (`aiAgentStep`) | gateway extended with tools and multi-turn conversation                      | 3 vendors, org's own key, usage ledger, no vendor names     |
| Agent runtime worker                 | claims queued runs and drives them                                           | lease / claim like screening-prep; `/api/public/agent-tick` |
| Tool registry                        | tools with checked inputs and read / write / external label                  | existing role checks and org scoping on every call          |
| Policy engine                        | autonomy dial, template whitelist, budget                                    | gates override every setting                                |
| Agent identity                       | "agent acting for this person"                                               | logged in `audit_log`; never exceeds that person's rights   |
| Event outbox (`agent_events`)        | domain events from existing choke points                                     | drained by the orchestrator                                 |
| Run + step store                     | `agent_runs`, `agent_steps`                                                  | resume after crash; replay                                  |
| Decisions inbox                      | `agent_tasks` + UI                                                           | edit-then-approve, bulk approve, escalation                 |
| Guards                               | injection defence, I/O validation, step / token / time limits, kill switches | reuses `untrusted()`, `INJECTION_RULES`                     |
| Observability                        | logger, traces, metrics rollup, dashboards, alerts (§9)                      | redacted, tenant-scoped, OpenTelemetry-shaped               |
| Eval harness                         | golden scenarios, gate-compliance tests, replay                              | runs in CI                                                  |

### A.5 Loops

| Loop                      | Runs              | Cycle                                                                               | Stops when                                  |
| ------------------------- | ----------------- | ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Orchestrator loop         | every tick (cron) | new events → requisition state → queue the right agent                              | no new events                               |
| Agent loop                | per run           | model → tool calls → results → model …                                              | final answer, needs a person, or budget hit |
| HITL loop                 | per decision      | agent asks → run pauses (no cost) → person approves / edits / rejects → run resumes | decision made, or timeout and escalation    |
| Schema-retry loop         | per model call    | bad output or tool input → error back to the model → retry                          | valid output, or retry limit                |
| Deadline / follow-up loop | every tick        | find stalled approvals, scorecards, candidate replies → nudge                       | nothing overdue                             |
| Outbox loop (exists)      | every 5 min       | send queued emails with retries                                                     | queue empty                                 |
| Telemetry rollup loop     | hourly / nightly  | steps + usage + decisions → `agent_metrics_daily` → alerts                          | —                                           |
| Learning loop             | weekly / monthly  | human-edit and rejection rates per agent → raise or lower autonomy                  | —                                           |
