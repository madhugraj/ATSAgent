# Security Policy

## Reporting a vulnerability

Email **security@yavar.ai** (or use the contact in README.md if that alias is not yet live).
Please include reproduction steps and affected URLs/endpoints. Do not open a public issue
for a suspected vulnerability.

- Acknowledgement target: **2 business days**
- Triage + severity decision: **5 business days**
- Fix or mitigation for Critical/High: **30 days**

We credit reporters in release notes on request.

## Scope

- `z-atsiq.yavar.ai` / `atsiq.yavar.ai` deployments and this repository's code.
- Out of scope: social engineering, volumetric DoS, spam, attacks against third-party
  providers (LinkedIn, Google, Microsoft, Zoom, OpenAI/Anthropic).

## Secure-development baseline

- Authentication: first-party credentials and database-backed sessions are delivered in Secure,
  HttpOnly cookies with a bounded seven-day sliding lifetime. Password hashes use scrypt; legacy
  bcrypt hashes are upgraded after a successful sign-in. One password policy (8–128 characters with
  upper, lower and digit) is enforced server-side on registration, reset and change. Accounts listed
  in `PASSWORD_LOCKED_EMAILS` (shared pilot logins) cannot change or reset their password; the
  account menu hides the option and the change/reset endpoints refuse it.
- Authorization contract: every tenant-scoped server function uses `requireOrg`, `requireRole`,
  `requireOrgOwner` or `requirePlatformAdmin`, and every query carries an explicit `orgId`
  predicate.
- Identity lookups are exact: platform-admin, member, careers-address and inbound-inbox lookups
  compare `lower(column) = lower(value)` (`sameEmail`, src/server/same-email.ts), never
  `ilike(column, value)`, so an `_` or `%` in an address cannot match someone else's address or
  another organisation's inbox. User search text inside ILIKE is escaped (`escapeLike`,
  src/lib/search-text.ts). Server middleware and query scope are the mandatory tenant boundary. Row-level
  security is being added as a fail-closed backstop (`docs/security/rls-design.md`): the tenant
  middleware runs each handler inside `withOrg` (`src/server/org-scope.ts`), and every statement
  then runs in a short transaction that sets the transaction-local `app.org_id`. Database roles
  `atsiq_app` (tenant, subject to RLS), `atsiq_system` (cross-organisation workers, bypasses RLS,
  `DATABASE_URL_SYSTEM`) and `atsiq_readonly` are created by migration 0138 where the migrating role has CREATEROLE; in production 0138 ran on 2026-12-14 as `scouts`, which has no CREATEROLE, so they do not exist yet (checked 2026-12-16), and `atsiq_app` is created by the database operator at the cutover. Policies are generated
  from the schema (`scripts/gen-rls-policies.ts` → `drizzle/rls/enforce.sql`) and CI proves they
  isolate tenants for `atsiq_app`, and every entry point runs inside `withOrg` or an allow-listed `withSystem` scope
  (`docs/security/rls-design.md` §2b, enforced in CI by `scripts/check-system-scope.ts`); public
  link functions, agent runs and outbound email run inside the one organisation they belong to. Migration 0139 enables RLS (not forced) on every tenant table, and CI
  fails when a tenant table lacks it (`scripts/check-rls-coverage.ts`). Postgres enforces isolation once
  `DATABASE_URL` connects as `atsiq_app` (`docs/security/rls-cutover.md`); the table owner, used for
  migrations and `DATABASE_URL_SYSTEM`, is not filtered.
- Roles are stored in a separate membership-role table. Platform administration is a separate,
  server-validated allowlist and is never inferred from browser storage.
- Candidate merges (candidate identity, `src/server/candidates/identity.server.ts`) are
  org-scoped like every tenant query — identity keys are unique per organisation, so identical
  contact details in two tenants never match. A merge is a privileged decision: the client
  confirms through step-up, the server re-verifies both rows inside the caller's org, records a
  reversible undo snapshot, and appends `candidate.merge` / `candidate.merge.undo` /
  `candidate.merge.suggestion_decided` to the audit log; unauthenticated surfaces (public apply)
  are lookup-only and can never mutate or merge an existing record.
- HR copilot data is role-filtered on the server (`src/lib/copilot-scope.ts`,
  `src/server/copilot/data.server.ts`): recruiters receive no pay or budget figures, hiring
  managers and department heads only their own roles and approvals at their stage, governance
  (audit log, agent issues, AI usage by feature) only leadership; tools outside a scope are not
  offered to the model, so a prompt cannot widen access. Candidate names from pool lookups are
  fenced as untrusted. A proposed agent hand-off is stored server-side and started only by the
  person's click (claimed once); the client never supplies the goal.
- Microsoft 365 careers mailbox: the normal connect is a sign-in as the mailbox with ATSIQ's
  Microsoft app and delegated `Mail.Read` (it can read only the account that signed in). It is
  started by the HR head only, the signed connect state names the mailbox purpose, the account must
  be on the organisation's own domain (personal mailboxes refused), and the connect is audited
  (`integration.credentials.connect`). The fallback is the organisation's own Entra app; either
  way credentials are stored in `integration_credentials` (encrypted), saved and removed by the
  HR head with an audit entry.
  The app needs only the Graph application permission `Mail.Read`, which the organisation should
  limit to the careers mailbox with an Exchange application access policy. The poller is
  read-only, calls fixed Microsoft hosts, validates the tenant and mailbox before they enter a
  URL path, and files mail under the connection's organisation — never by the recipient address.
- Personal data at rest (DPDP Act s.8(5) safeguards): every stored file — CVs and the
  candidate's pre-onboarding documents (ID, photo, payslips, letters, certificates) — is
  AES-256-GCM encrypted before it reaches object storage, bound to its storage path so a copied
  file will not open. What was read from those documents (full ID numbers, pay) and the
  candidate's typed education, experience and pay are encrypted column-by-column
  (`onboarding_documents.extracted_text/extracted/declared`,
  `onboarding_declarations.pay/experience/education`). Keys are HKDF sub-keys of
  `SECRET_ENCRYPTION_KEY`, one per purpose. Data saved before this was re-written by
  `scripts/encrypt-at-rest.ts`. Erasing a candidate deletes their whole
  `<org>/onboarding/<candidate>/` folder as well as their CVs.
- Secrets: `SECRET_ENCRYPTION_KEY` encrypts stored credentials (AES-256-GCM); OAuth state
  is HMAC-signed with required secrets; no secret values are committed. Every organisation supplies
  its own AI provider key, and no deployment-level AI key is used as a fallback (sole exception: the
  third AI try a platform super user may switch on per organisation — see "AI fallback provider"). That includes the
  AI voice for phone screening: the organisation's Google API key or a Vertex AI service-account key
  it uploads (validated, stored encrypted, reported to the browser only as "stored"; saving and
  removing it are audited `ai.voice_credential.save` / `.remove`). The PBX extension the voice
  worker dials from (`SIP_*`) is deployment configuration; phone numbers are never logged.
  Panel members may be phoned too (the panel time check, migration 0092): only the HR head can
  set a panellist's mobile, the browser sees its last four digits only, each change is audited
  `panelist.phone_set` (last four digits), the number is never given to the model, and a
  panellist's "don't call me" is recorded (`panelist.ai_call_opt_out`) and honoured by the dispatcher.
  Panellists can add their own mobile through a private `/panel-mobile/<token>` link (0093): the
  token is an HMAC of the server secret and the panellist, only its SHA-256 is stored, the public
  server functions are rate-limited with every RPC, return only the first name, organisation and
  last four digits, and a save is audited `panelist.phone_set` as the panellist.
  On a call the assistant says it is an AI; nothing is recorded before the candidate consents, the
  transcript is kept only after consent (no audio is stored), answers are accepted only for the kit's
  questions, and what it may write about the candidate is notice period and availability — the
  schema refuses pay fields (audited `compensation.recorded`, actor `agent:screening_call`).
  A candidate who asks not to be called by the AI assistant (on a call, or told to the team) is
  never requested, dialled or retried again — checked when a call is asked for, when it is claimed
  and just before dialling — and calls already waiting are cancelled (audited
  `candidate.ai_call_opt_out`; only TA, the HR head or the CBO can clear it, audited
  `candidate.ai_call_opt_in`).
  Silent panel agent (docs/silent-panel-agent-plan.md): only when the HR head switches it on
  (audited `panel_agent.settings_changed`) are a round's online meeting's own transcription
  switched on and its transcript read back, with the organisation's own meeting credentials (the
  extra read-transcript permission is asked for at connect time only then). The provider's meeting
  reference is read from the join link on the server, never taken from the browser; Zoom's
  transcript download is checked to be a Zoom host and fetched through `safeFetch`. The candidate's
  invite says the call is transcribed; a candidate who declines has it switched off and any stored
  transcript deleted (audited `interview.transcription_declined`). Transcripts are candidate data:
  org-scoped (`interview_transcripts`) and deleted with the application and the candidate.
  The L1–L3 panel agents never see a transcript or their own score: their tools read the
  transcript, send it to the AI gateway only inside `untrusted(...)` with `INJECTION_RULES`
  (features `panel_assess`, `panel_summary`, zod-validated), store the view hidden in
  `panel_assessments` and return counts only — so no approval card, run log or message carries the
  score. Each agent's tools refuse rounds of another level. Quotes are kept only if they are in the
  transcript, and any summary sentence carrying a score, verdict or recommendation is dropped
  before the panel's e-mail is sent.
  The agent's view is compared with the panel's only after every panellist has scored, by a
  fixed rule in code; the HR head's review card is built by the system (the agent cannot write
  it), and the decision runs as the HR head with `assertRole` — no agent moves a candidate.
  Reconciliations and decisions are audited (`panel_review.reconciled`, `panel_review.decided`).
  A scheduling call books only the offered times or up to three alternates checked free when it
  is arranged — by number, never a free-form time — through the same booking core as the
  candidate's link (one booking per offer). Voice goes first: the system (never the agent)
  arranges the call when times are offered, under the offer's approval, and e-mails the link
  only if the call does not book (audited `scheduling_call.requested` with `callFirst`, and
  `interview.slots_offered` with `via`).
  Staff are confidential to candidates: the interview invite e-mail, its calendar file and the
  time-choice page say only who an interview is with ("the hiring team" / "a panel of N from the
  hiring team", `src/lib/interview-with.ts`), never a name; and on calls neither voice agent names or describes the hiring manager,
  recruiters or the interview panel — the call's facts carry only how many interviewers there are,
  and the only contact given is the organisation's mailbox. Each voice agent's dos and don'ts are
  one charter (`src/server/voice/charter.ts`, `docs/voice-agents-charter.md`), printed into every
  call and the source of its must-never list.
- Voice Guard (docs/voice-guard.md): every answered AI phone call is reviewed after it ends,
  observe-and-report only. The agent has two tools: read one call, and file its review. It has no
  tool that touches a call, a candidate or a decision. Candidates are told the call "is checked
  for quality", and their consent is refused in code until that was said. Without consent nothing
  they said is kept, and only the call's line stats (no words) are reviewed, by the system. The
  transcript reaches the Voice Guard as untrusted data. Its findings must quote the transcript; a
  quote not in the named turn is dropped. Reviews quote transcripts that carry stated pay, so
  Call reviews is for TA, the HR head, the CBO and owners only. Marking a review is audited
  (`call_review.acknowledged`, `call_review.requeued`). Reviews and the call's stored brief and
  line stats are erased with the call. The Voice Guard cannot be switched off while an AI phone
  agent is on.
- Rate limiting on all public HTTP routes and server-function RPCs (`src/server.ts`), a tighter
  budget on `/api/auth` mutations (sign-in, registration, password reset), shared across
  instances through Postgres when `RATE_LIMIT_STORE=postgres` (production).
- CSRF guard on every mutating server-function RPC and `/api/auth` call (Fetch-Metadata
  `sec-fetch-site` plus an origin allowlist — the session cookie is `SameSite=None` for the
  browser companion, so the browser alone cannot be the boundary); HSTS on every response and a
  `default-src 'self'` content-security policy (2026-11 audit N-5).
- SSRF connect pinning: after `safeFetch` vets a user-supplied host, the connection is pinned to
  the vetted address with an undici dispatcher, so a DNS rebinding between the check and the
  connect cannot retarget the socket (2026-11 audit N-2; Bun's fetch ignores dispatchers, where
  the pre-connect vetting remains the guard). Every address the host resolves to is vetted (one
  private address refuses the host); when one is unreachable, the next vetted address is dialled,
  only after a connect-phase failure (nothing sent, so nothing is replayed), with a 4 s connect
  timeout per address inside the request's overall timeout.
- Step-up re-authentication: releasing an offer and rejecting candidates in bulk (directly, or by
  approving an agent's offer release or rejection batch) need the password re-entered in that
  session within 10 minutes; audited `auth.step_up` / `auth.step_up_failed`, locked after five
  wrong passwords in 15 minutes.
- Sandboxed document parsing: with `PARSER_URL` set, uploaded and mailed documents are parsed by a
  separate service with no network egress, no roles and IAM-only invocation, never in the app
  process; an unreachable parser yields no text (`infra/network/parser-sandbox.sh`).
- SSRF gate: server-side fetches of user-supplied URLs go through `src/server/safe-fetch.ts`.
- Auditing: privileged actions append to `audit_log` (`src/server/audit.ts`), including member
  invites (`member.invited`) and interviewer-profile changes (`member.interviewer_profile.set`,
  owner, CBO or HR head only), a role's hiring manager (`requisition.hiring_manager_set`, an active
  member only) interview-plan changes (`requisition.interview_plan_updated`) and approved interview panels
  (`role_panel.approved`, decided by the role's hiring manager or the HR head — agents only propose
  with `propose_panel`, a proposal tool that always opens a person's decision), stand-ins for one
  candidate's round (`round_substitute.approved`, same deciders, proposed with `propose_substitute`)
  and interviewers saying they cannot make a round (`interview.interviewer_unavailable`, only
  someone on that round, before it starts), and recruiter overrides of a match score
  (`match_score.override`, a reason of at least 10 characters required by the server).
- Observability data: request logs, metrics and SLO tables hold ids, route templates (ids replaced
  by `:id`), status, durations and counts only — never request bodies, candidate content, prompts,
  tokens from URLs or vendor/model names. Metric labels are a fixed low-cardinality set
  (`route_group`, `method`, `status_class`). `/metrics` is off unless `METRICS_TOKEN` is set, then
  requires it as a bearer token (constant-time compare) and is rate-limited like other public paths.
  The Service health page and its server function are platform-admin only; SLO alert webhooks are
  HMAC-signed and sent through `safeFetch`; SLO alert notifications are audited. Incoming
  `traceparent` headers are validated and only their ids are reused.
- SOC 2: `docs/security/soc2-controls.md` is the auditor-facing control description, by Trust
  Services Criteria. Platform → SOC 2 controls (`/platform-soc2`) shows it, as built into the
  running release, with print and PDF export, to platform super admins only: it is bundled on the
  server and returned by a `requirePlatformAdmin` server function, never shipped in the browser
  bundle. `docs/security/soc2-status.md` is the internal engineering note and is not shown there;
  when a gap in it closes, update the matching control and exception in the controls document.
- AI safety (full reference: `docs/guardrails.md`): untrusted CV, JD, profile and mail text is
  fenced with `untrusted()` before prompting, and every fence look-alike (any case, spacing,
  attributes, full-width brackets, invisible characters) is stripped so the fence cannot be closed
  early. Structured model responses are schema-validated before use, including the CV scorer.
  A deterministic tripwire checks CV text at intake and scoring alongside the model's own flag; a
  flagged candidate is never recommended "select" and never auto-advances. An agent run whose tool
  output tripped the tripwire is tainted: every later write or outbound action waits for a person,
  whatever the autonomy level. Text hidden in a CV (white, tiny, invisible, hidden Word runs)
  is removed and replaced by a marker that flags the candidate; the public apply page fences and
  validates the applicant's CV text. Strings in model output that repeat the system prompt's
  instructions are redacted. The organisation profile has a two-person rule (author ≠ approver,
  self-approval only when no other approver exists, audited) and a score-drift health rule.
  Organisations can cap monthly AI tokens and daily automatic scorings per role (gateway-enforced,
  audited `ai.limits.save`). Switching an agent to Autonomous needs a passed model safety check —
  red-team probes against the organisation's own model, valid 30 days for that model, audited
  `ai.safety_check.run` (`docs/red-team.md`). AI decisions retain evidence and permit audited
  human override.
- AI usage ledger: every provider request is recorded in `ai_usage_events`
  (organisation, feature, provider, model, token counts, attempt, latency, outcome) directly from
  the gateway. The ledger is read-only to platform super admins via `/platform-ai-usage` and gives
  per-tenant AI visibility without exposing model identities to tenant users — vendor and model
  names stay inside the organisation's own integrations settings.
- Files: CVs and screening recordings remain private in S3-compatible storage and are served through
  authorised application paths rather than public object URLs. E-mail brand logos stay private
  too: they are embedded in each e-mail as an inline `cid:` attachment, never linked by URL, and
  uploads are checked as real PNG/JPEG (magic bytes, 1 MB cap); changes are audited.
- CI: typecheck, lint, `bun audit --level high`, gitleaks, integration tests (`.github/workflows/ci.yml`).
  Actions are pinned by commit SHA and base images by digest; Dependabot proposes updates; the CI
  token is read-only; deployed images carry an SBOM and SLSA provenance and are deployed by digest.

## Data and dependency boundaries

PostgreSQL is the operational system of record. Authentication, files, AI providers, meeting services,
email and job boards are external trust boundaries with narrowly scoped credentials. Public capture,
webhook, OAuth callback and scheduler endpoints validate callers, validate payloads and are rate limited.

The candidate's offer page (`/offer/<token>`) is public in the same way: a 64-hex token set when the
offer is released (a revision gets a new one), showing only that offer's role, CTC, joining date and
letter; it records one answer (accept, decline, ask for changes) on a released offer — claimed in the
update itself — and its server functions are rate-limited with all other RPCs.

The candidate's pay & availability page (`/pay/<token>`) is public in the same way: a 64-hex token per
request, showing only the candidate's first-party view (name, role, organisation, due date) — never
any amount, not even their own after submitting. It records one submission (claimed in the update
itself; expected CTC, notice period and consent are required and range-checked), refuses closed,
cancelled or expired links, and its server functions are rate-limited with all other RPCs. The
answers are readable only by TA, the HR head, the CBO and owners (role-checked server-side); audit
entries and thread messages record that details changed, never the amounts.

Deleting a hiring-desk chat is limited to chats still gathering details (their starter, or the HR
head / CBO / owner) or holding only an unused draft requisition (HR head / CBO / owner, with a reason);
the server enforces the stage and role. Deletions are audited, hidden at once and restorable by an
owner for 30 days, then purged; agent runs and the audit log are kept.

Requisition scoring weights decide how every candidate is ranked, so they are role- and stage-checked
on the server: a draft by its raiser or the HR head / CBO, an approved role by the HR head / CBO only,
never while in approval (send it back for changes instead) or once closed; they must total 100 and every
change is audited with its before and after values. Sending a requisition back for changes is limited to
the current approver, its raiser and HR leadership, and is recorded on its approval trail.

A talent-pool member's opt-out link (`/api/public/contact-preferences?t=<token>`) carries an HMAC
of the candidate id signed with `SESSION_SECRET` (constant-time compare). GET only shows a confirm
button, so mail scanners that prefetch links change nothing; POST records the opt-out, suppresses
queued invitations and introductions and appends `candidate.contact_opt_out` to `audit_log`. It is
rate-limited with every `/api/public` path.

The candidate's pay discussion page (`/negotiate/<token>`) is public in the same way: a 64-hex token
issued only when a person approved the message, showing that message, the proposed figure and its
levers; it records one answer (accept, another figure, a call) — claimed in the update itself —
refuses closed links, and its server functions are rate-limited with all other RPCs. The message is
never sent without a person's approval, whatever the agent's autonomy (the tool has no pre-approvable
template), and no figure above the approved ceiling can be agreed.

The AI pay call (Negotiation call agent, docs/negotiator-voice-agent.md) never holds the ceiling or
band: its prompt carries no figure, and no in-call tool takes an amount — `state_offer` hands back the
words for the approved proposal or the one improved figure (above the proposal, at or under the
ceiling, checked by the database). An agent's request for the call is never pre-approved (the HR
head approves every one); TA / HR arranging it need a pay role. The call writes only what it heard
(`offer_negotiations.call_outcome`); "agreed" is still set only by a person through
`recordNegotiationOutcome` (role-checked, ceiling-guarded). Audit entries and thread posts carry no
amounts.

The candidate's interview-time page (`/schedule/<token>`) is public: the token is 64 random hex
characters, it returns only the round, role, organisation, the interviewer's first name and the
offered times, it can book one of those times once (the offer is claimed before booking and every
time is re-checked as free), and its server functions are rate-limited with all other RPCs.
Calendar access for availability is free/busy only — event titles and details are never read.

The interview-time confirmation page (`/confirm/<token>`) is public in the same way: one 64-hex
token per person per time asked, it returns only the round, role, organisation and time(s) (the
candidate's name only to a panelist), it records one answer (accept — for offered times, which of
them — or decline, with an optional suggested time validated server-side and an optional note
stored as plain text and never sent to an AI model), every answer is written to `audit_log`,
and its server functions are rate-limited with all other RPCs. A re-schedule supersedes old
tokens. The hiring team's "Send invite now" is behind `requireOrg`, scoped by `org_id`, and audited.
A panelist who accepted can, from the same token, move the round once or step down (the new time
is re-checked server-side against the panel's free times, the earlier rounds and the hiring SLA —
the client's list is never trusted; one change per panelist per round is claimed atomically; both
audited), and propose a change to the round's scorecard. A proposal is validated server-side
against the role's must-haves and the 10-point share limit, reviewed by the AI through the gateway
(`plan_change_review`, with the proposal and the job description fenced by `untrusted(...)` and
the reply zod-validated), and applied only when the role's hiring manager, the owner, or the HR
head after 4 hours approves it behind `requireOrg` (re-checked against the plan at that moment;
proposal, approval and rejection audited).

An external panellist's scorecard page (`/scorecard/<token>`, docs/panel-directory.md) is public in
the same way, for people on an interview panel who have no account (a client, an advisor). The
token is 64 hex characters derived with HMAC-SHA-256 from the server secret and the interview,
panellist and booked time (a resent brief carries the same link; a reschedule replaces it); only
its SHA-256 is stored (`panelist_scorecard_links.token_hash`). It returns only the round, role,
candidate name, the panellist's own name, the round's focus and competencies, and — while the link
is valid — the candidate's profile, skills and CV text (never pay, offers, notes, match or
screening; nothing about the candidate once it has expired); it accepts one final
scorecard, only once the interview has started and until seven days after it; an external
scorecard never moves a candidate into the offer pipeline (that waits for the HR head); its server
functions are rate-limited with all other RPCs; the submission is audited
(`scorecard.submitted_by_link`). The external panellist's brief leaves out internal material — match
score, screening result and the candidate page. Panel directory entries are added by the HR head
(Team page or the hiring desk card the Interview coordinator raises); typing someone in is
approving them, recorded as self-approved in `panelist.added`. Adding an internal panellist with a
company-domain address invites them with the Interviewer role only (same domain gate as any invite,
audited `member.invited`); taking a panel-only member off panels removes their membership and roles
(`member.removed`). A private link stops opening once its holder is off the round or the round is
cancelled. An invitation is claimed only by a signed-in user with a verified e-mail that matches it,
into a live organisation, once (`user_id is null` guard), audited `member.joined`.

**Panel-only members (`interviewer` role, migration 0081).** A colleague who only sits on interview
panels is invited with the Interviewer role. A member whose _only_ role is `interviewer` (and who is
not the owner) is denied by default: `activeOrgOf` resolves them to no organisation, so
`requireOrg`, `requireRole`, `requireOrgOwner` and `assertRole` all refuse them, and the few places
that read membership directly (`orgOf` in org.functions, collaboration, notifications) check
`assertNotPanelOnly` / `isPanelOnly`. Only functions using `requirePanel` admit them — My
interviews, scorecard submission, "can't make it", "didn't happen" and `myRoundBrief` — and each is
limited to rounds whose interviewer or panel is the caller's own email. Their brief includes match
and screening highlights (they are internal); the app shell shows them only My interviews. Any
other role alongside `interviewer` restores normal access. Use `requirePanel` only for functions
already limited to the caller's own rounds.

Job-board application webhooks (`/api/public/boards/<provider>/<token>`) authenticate on two
factors: a per-connection delivery token (24 random bytes, stored encrypted with a SHA-256 hash
lookup — the capture-token precedent) and, where the board's contract defines one, a signature
header verified as HMAC-SHA256 over the raw, unmodified body with a timing-safe comparison
(Indeed's `X-Indeed-Signature`). Requisitions are never accepted from a vendor payload — the
application is routed through ATSIQ's own org-scoped posting rows, and every delivery is stored
first in `board_webhook_events` (deduplicated, signature failures kept for forensics, terminal
rows purged after 30 days). Publishing and webhook rotation are `hr_head`-gated and audited.

Job distribution (`docs/job-distribution-research.md`) never logs into a job portal or reads a
portal's CV database — every portal's terms forbid automated access; channels without an
integration are posted by a person. The public job feeds (`/api/public/feeds/<token>/<format>`)
are rate-limited with every `/api/public` route and list only approved roles the HR head put on
that feed, never roles hired for a client, and only what a candidate may see (no budget, band,
weights or approval trail); the feed token is 24 random bytes stored with `encryptSecret` and a
SHA-256 lookup hash, replaceable by the HR head (audited). Google for Jobs structured data is
built server-side from the same candidate-facing fields and escaped for an inline script; the
Indexing API is called only at Google's two fixed endpoints with a platform service account.
CVs a portal hands over under terms that limit them to the role they were for (Naukri, Internshala,
Job Hai — `candidates.pool_use = 'role_only'`, migration 0045) are never added to another role,
searched, matched, invited or shown through a consortium pool share, and are erased 30 days after
their roles are over — only after the HR head approves the Distribution agent's request, even for
an Autonomous agent (audited `candidate.erase_role_limited`, counts only; health rule
`distribution.role_limited_retention` flags any kept a week longer). The ATSIQ Capture companion posts on portals with no integration (Internshala, Apna) only in the
person's own signed-in browser and only when they press it: it fills the form and never submits,
never stores or sends a portal password or session, and records a posting
(`/api/public/distribution`, authenticated with a token derived from the capture key so a
key visible to a portal cannot be replayed against candidate capture, rate-limited,
CORS-allowlisted) only with a
listing link on that portal's own domain. Tracked apply links keep only known channel names (`?src=`), so a link cannot invent a source.
Including a role on a feed, recording a hand posting and switching Google listing are
`hr_head`-gated and audited.

The organisation profile (`org_profiles`, `org_profile_versions`, migration 0054) is written by the
HR head, CBO or owner and approved, sent back or declined only by the HR head or an owner
(`assertRole('hr_head')`, which the owner passes), server-side — from the Profile page or an
agent's approval card (gate subject `org_profile`), never by an agent. Before anything is saved,
lines carrying a pay figure (a money amount, LPA/CTC, lakh/crore/k or a percentage next to a pay
word) or a staff member's name, e-mail or phone number (organisation members and HRMS employees)
are refused with the reason; the audit entry records the reasons, not the text. Text that reads
like instructions to an AI is flagged to the approver. Approved versions are never edited; every
draft, edit, submission, decision and change to the "require an approved profile" setting is
audited (`org_profile.*`). That setting is enforced in `createRequisitionCore`, so the requisition
page, the hiring desk and the Requisition agent are all refused alike.

Agent telemetry leaves the platform only to destinations an organisation configures (HR head /
CBO / owner, audited as `agent.telemetry.updated`): OpenTelemetry trace export and alert webhooks
are sent through `safeFetch` (https only, private ranges blocked), collector header values and the
webhook signing secret are stored with `encryptSecret` and never returned to the browser, and
alert webhooks are signed with HMAC-SHA256 (`X-ATSAgent-Signature: sha256=<hex>`). Exported spans
and alerts carry ids, rule names, statuses, timings and token counts only — no goals, prompts,
candidate content or model names.

## Labour law & policy sources

The Labour law & policy agent (docs/labour-policy-agent-plan.md) fetches only the
organisation's approved policy sources (`policy_sources`, https only): each read
goes through `safeFetchText`, must stay on the source's own host (a redirect off
it fails the read), and never follows links or searches. Adding, seeding or
pausing a source is limited to the HR head, the CBO or an owner and is audited.
Page text reaches the model only as the tool's untrusted output; a finding is
refused unless its quote is on the page that was read, and nothing becomes an
organisation rule until the HR head approves it (`policy_finding` gate, audited,
captured for training behind consent). Reads are reused for 12 hours and
unchanged pages cost no AI call.

The offer check (L3) sends the offer letter to the model only as untrusted data,
validates the result with zod, never marks a skipped rule as passed, and blocks
approval on a "fix needed" unless the HR head overrides it with a reason
(audited). The screening call accepts "not allowed" for current pay only when an
approved rule where the job is forbids asking it.

## Organisation agreements

An organisation cannot be created without its registering signatory accepting the current Terms of
Service, Privacy Policy and Data Processing Agreement (`src/lib/legal/`): `createOrganization`
validates the acceptance and refuses versions that are not current, and every acceptance is stored in
`org_agreements` (migration 0052) with the signatory's user, name, title, work email and time, and is
audited as `org.agreement.accepted`. The request IP is kept only as an HMAC-SHA256 keyed with
`SESSION_SECRET`, never in the clear. Re-acceptance of a new version is owner-only
(`requireOrgOwner`) and scoped to the owner's organisation; until it is done the workspace shows a
blocking step (owner) or a waiting screen (members). The cross-tenant view is `requirePlatformAdmin`.
Rows are deleted with the organisation; the audit entries remain.

## Agent grants per organisation

An organisation may run a stock agent only when the platform super admin granted it
(`org_agent_grants`, migration 0109), a workflow granted to the organisation uses it (any approved
version of it), or it is always available: Aditi, and the Voice Guard (a call that happened must
always be reviewed). Every other agent is locked: shown read-only in Agent settings, refused by
`saveAgentPolicy` when switched on, by `loadPolicy` (enabled = enabled && granted), by `startRun`,
and on every run leg (a run whose grant was revoked stops with a health warning,
`harness.agent_locked`; dry-run replays are exempt, they act on nothing real). Phone calls are
gated too: the call request checks (`checkScreeningCall`, `checkSchedulingCall`,
`checkNegotiationCall`) refuse a call whose agent is not granted, and the dispatcher never dials a
due call whose agent is not granted (`CALL_AGENT`) — it waits. Granting a workflow is the platform
approving its agents for that organisation: they may then also run outside the workflow. Grant
changes are `requirePlatformAdmin` (`readOrgAgentGrants` / `setOrgAgentGrant`) and audited as
`platform.agent.granted|revoked`; approving a registration grants the standard hiring set
(`STANDARD_GRANTS`) — phone calls, offers, onboarding, evaluation and labour policy stay locked.
Enforcement applies once an organisation has any grant row: the migration gives every existing
organisation one and grants every agent it uses today (switched on in Agent settings, and the call
agent of every kind of call switched on in Phone calls); a new registration, and an organisation
made by `scripts/bootstrap-org.ts`, gets one at creation (registration is undone if that fails);
organisations with none (agent eval sandboxes) keep the pre-grant behaviour. Grants are cached per
process for up to 30 seconds (invalidated at once on the instance that changed them, including
workflow grants and profiles).

## Agent studio and hosted agent API

Agent studio is a platform console page (`/platform-agent-studio`); every server function in
`src/lib/platform-agent-studio.functions.ts` is `requirePlatformAdmin`, and no organisation route reaches
it. Studio agents (`agent_blueprints`, migrations 0080 and 0082) are built only from the studio's tool
catalogue (stock tools minus identity-bound ones). `blueprintProblem` (`src/server/agents/blueprints.server.ts`)
refuses other tools, renamed tools that read as a human decision (`isGateToolName`, the registry's own ban),
names that drop or add a propose_/request_/submit_ prefix or clash with the human tools, unknown roles or
decision kinds, empty instructions or must-never lists, and raised step limits. The injection and operating
rules are always prepended; tool inputs stay the stock contracts and renamed calls run the real tool, so every
tool-level check (approvals, pre-approved templates, policy, org scoping) still applies.

Lifecycle: a version must pass its sample-data tests (`studio-test.server.ts`: stand-in tools in a test
organisation the super admin owns, on its own AI key — nothing real is read or changed) before it can be
approved (`approveProblem`; self-approval is recorded), and only an approved version can be published
(`publishProblem`) as an immutable manifest in `studio_agent_versions`. Runs of `studio:<slug>` resolve to the
published version **only in organisations holding a live grant** (`studio_agent_grants`; checked on every
start and step), pin the version they started on, and still need the organisation's own switch, autonomy and
budget. Withdrawing a grant refuses new runs and cancels open ones. Every step is audited
(`platform.studio_agent.*`).

`/api/agents/*` and `/api/mcp` take platform-issued keys (`atsk_…`): only the SHA-256 hash and a short prefix
are stored, the key is shown once, and revoked keys, unpublished or archived agents, a changed workspace, a
workspace without a grant, or a principal who no longer owns it are refused. Requests are rate-limited per
caller per path (60/min) and per key (30/min) in `src/server.ts`. Responses and packages carry no AI vendor or
model fields.

## Agent workflows

Workflows (`src/lib/platform-agent-workflows.functions.ts`, all `requirePlatformAdmin`) only decide which
agent runs next. The engine (`src/server/agents/workflows.server.ts`) starts agents through `startRun`, so the
organisation's switch, autonomy, budget, studio grants, de-duplication and every human decision inside the
agent still apply; it acts for the role's owner (else the person who caused the event). Conditions read only
the event payload, the subject type and the last agent's status / result (`graphProblems` refuses other fields),
goals are filled from the same fields, graphs cannot loop, and only published, tested, approved versions run,
in organisations holding a grant (granting checks the studio agents it uses). Withdrawal cancels live runs;
every step is audited (`platform.agent_workflow.*`) and each run keeps its history.
The **Build with chat** assistant (`assistWorkflow`) only returns a draft to the canvas — it never saves,
approves, publishes or grants; the super admin's messages enter the prompt through `untrusted(...)` with
`INJECTION_RULES`, the model JSON is zod-validated, and the call uses the AI key of an organisation the
caller owns (checked server-side), never a platform key.
The organisation's view of granted workflows (`orgWorkflows`) is read-only, org-scoped (`requireOrg`, every query
filtered by `orgId`) and limited to HR head / President-CBO / owner; switching an agent on from it uses the
existing `saveAgentPolicy` path.
The workflow API (`/api/workflows/…`, `src/server/agents/workflow-app.server.ts`) takes organisation-issued keys
(`atsw_…`, one workflow each; only the SHA-256 hash is stored; issue/revoke by HR head, CBO or owner, audited),
rate-limited per caller and per key in `src/server.ts`. A key acts as the person who issued it, is refused once
revoked, once the workflow is withdrawn or archived, or once that person is no longer an active member, and every
query is scoped to the key's organisation and workflow. Responses carry no request text and no vendor fields.

## Filing a job description

No client request carries JD content to be stored. The requisition page asks the server to draft
a JD from the requisition (`draftJobDescription`) or hands it the person's own text
(`importOwnJobDescription`); both live in `src/lib/jd-file.server.ts`. Every path that files a
person's own document — that page, the JD agent's `import_jd_version`, the hiring desk and workflow
threads, and bulk JD import — first asks the model whether it is a job description at all
(proposals, tenders, brochures, CVs, contracts and reports are refused, and a reply without a
verdict counts as "not a JD"), and `saveJobDescriptionCore` refuses any version without duties and
must-have skills. A person's own JD and a JD reused from another role always go to the department
head (`forceReview`), even in one-level organisations where the requisition's approval covers a
drafted JD. Such versions carry `requires_review`, so a later one-level requisition approval never
sweeps them up. The approver's edited text passes the same internal-line check. Only bulk import
under the organisation's explicit, audited auto-approve policy skips the review.

## Requisition pay visibility and roster access

- Budget CTC and the CTC band of a requisition leave the server only for its creator (`created_by`), its hiring manager (`hiring_manager_member_id`), department heads, HR heads, the CBO and owners. `listRequisitions` / `getRequisition` (`src/lib/queries.functions.ts`) pass every row through `redactPay` (`src/server/pay-visibility.server.ts`), which nulls those fields and sets `pay_hidden`. `updateRequisitionCompensation` and band edits in `editRequisitionInApprovalCore` refuse anyone who may not see the role's pay. Server-side logic keeps reading the band from the database.
- The team roster (`listMembers`, names, e-mails and roles) is for the owner, HR head and CBO only (`assertRole`). The same holds for the Integrations page's reads: `listSourceIntegrations`, `getAiSettings` and `captureSetup` (which returns the organisation's capture token).
- The creator of a requisition may correct it while it is `pending_dh` and no approval was recorded since it was last sent back (`creatorMayCorrect`, `src/lib/requisition-correction.ts`); the trail entry is built server-side (`by: "creator"`) and audited as `requisition.edited_in_approval` with the changed fields. Approval transitions are unchanged.

## Bulk JD import

`/jd-import` (`src/lib/jd-import.functions.ts`, every function `requireOrg` + `requireCapability("pipeline.requisitions")`;
cores in `src/lib/jd-import.server.ts` assert HR head / President-CBO / recruiter and filter every query by `orgId`).
JD text and the tenant's sector list enter the extraction prompt only through `untrusted(...)` with
`INJECTION_RULES`; the pairwise duplicate comparison sends two structured profiles, also fenced; both calls are
zod-validated through `aiJson` (`jd_requirements`, `jd_duplicate_check`). Nothing is linked or created from a held
file without the recruiter's decision, and a decision is claimed atomically (one reviewer wins). Every matched
requisition passes `assertRequisitionInOrg` before a link or a pipeline seed. Auto-approved requisitions exist only
when tenant governance enabled `auto_approved` (step-up, audited); the core then writes the trail entry
server-side with `policyAuditId` pointing at that audit row and fails closed when none is found or a later change
switched the gate back. Variant seeding never copies `role_only` (portal-terms) or merged candidates. Sector-list
edits are HR head / President-CBO only and audited (`sector_taxonomy.updated`).

## Training data

`training_inferences` and `training_feedback` hold prompts and outputs that
include candidate personal data, so they are treated like the candidate record:
written only for organisations whose owner agreed (off by default, audited),
deleted with the candidate or organisation, after the retention period, or on
an owner's request, and exported only pseudonymised and audited
(`scripts/training-export.ts`). Model and vendor names in these tables never
reach the client. See docs/agentic-plan.md §14.

## Release evidence

`VERIFICATION_REPORT.md` records the latest automated and browser checks. A fresh application security
scan and production dependency scan are required before each publication. Provider integrations that need
customer credentials are reported as environment-dependent rather than represented as tested.

## Pre-onboarding documents

Candidate proof documents (photo ID, experience letters, payslips, education
certificates) are stored in private object storage under an organisation-scoped
path, and every read re-checks that prefix against the caller's organisation.
Extraction runs on the organisation's own AI credentials, with untrusted
document text isolated in the prompt and the model's reading validated against a
schema; any instruction-like content is reported to the reviewer rather than
acted upon. Upload, validation and rejection decisions are written to the audit
log with the acting user, and offer release is refused server-side until every
mandatory document type has been validated.

**Candidate upload links** (`/documents/<token>`, migration 0134). The document
request carries a private link that files each upload against the application
the link was issued for — never matched from a mail address or file name. Only
the SHA-256 of the 256-bit token is stored; one live link per application
(issuing a new one revokes the last), links expire (14 days by default) and TA
or HR can close them. Issue and revoke are audited. The page shows only the
checklist state (received / accepted / send again with HR's reason) — never a
stored file or an extracted figure. Uploads are limited to PDF, images, Word and
ZIP, 15 MB a file (40 MB a ZIP) and 40 files a link, claimed atomically before
any file is read, and the endpoint sits behind the per-caller server-fn limiter.

**Typed details and checks** (migration 0135). A government ID upload must name
the ID type (from the list for the organisation's country), the name and the
number as printed; a certificate upload names the qualification, institution
and year. The server refuses a malformed number before storing anything. The
typed name and number are compared with what the extraction agent read and with
the candidate's record; only the last four characters of a typed ID number are
stored. The candidate sees pass / fail per check so a wrong or someone else's
file is replaced at once; the agent's own concerns (signs of editing and the
like) go to HR only. Checks never approve — HR still validates every document.

**Consent and declarations** (migration 0136). Nothing can be typed or uploaded
on the page until the candidate ticks the consent statement (collection,
automated reading and verification with past employers and issuing
authorities); the time and statement version are stored and audited
(`onboarding.consent_given`). The candidate then declares employment history and
current pay, checked against the CV and the pay & availability form. Offer
release now requires consent, the declaration and a verified photo ID and
education certificate; experience letters and payslips are requested only after
acceptance (enforced in the agent tool, not just its instructions) and checked
against the declaration.

**Signed declaration, photo and the letter** (migration 0137). Education is
declared rather than proven before release; the certificate joins letters and
payslips after acceptance. Submit requires the candidate to tick a declaration
that everything given is true and that the offer may be withdrawn if later
proof does not support it (time and version stored, audited). Release needs a
verified passport-size photo (JPG/PNG only, 5 MB) and government ID; the
released letter prints that photo and the ID masked to its last four characters
— full ID numbers never appear in an emailed PDF.

**E-mail from tests and test data.** Under `bun test` (NODE_ENV=test) `sendTemplateEmail` never contacts the relay — what would have been sent is kept in memory (`testOutbox`) — and reserved test domains (`.test`, `.local`, `.example`, `.invalid`, `example.com/.org/.net`) are never mailed at all. Test runs had used the real relay and exhausted the daily quota with bounces, which also harms the sending domain's reputation.

## CV versions and claims (Candidate Identification A2)

- CV text reaches the claims prompt only through `untrusted()` with `INJECTION_RULES`;
  the model's JSON is zod-validated, and a claim is stored only when its quoted passage
  actually occurs in the CV (no invented evidence).
- A CV submitted on the public apply page that matches an existing person is stored as a
  pending version and never enters that person's profile until a recruiter accepts it.
- Merges keep the stricter of the two records' pool-use, consent and AI-call opt-out.
- Erasure deletes every stored CV version file, every claim, and any record merged into
  the erased person (tombstones), so no copy of their CV survives.

## Archive import (Candidate Identification A3)

- Zip archives are unpacked in the recruiter's browser; the server only ever receives
  individual PDF/DOCX/TXT/RTF files (≤15 MB each), never an archive to expand.
- Text is extracted in the sandboxed parser service, exactly like other CV intake.
- Staged files hold personal data with no owning candidate: each is deleted when its item
  reaches a terminal state, and a finished or cancelled import deletes its whole staging
  prefix. Trial runs keep only counts and hashed identity keys, never file bytes or
  contact details.
- Issues CSV cells are escaped against spreadsheet formula injection.

## Profile matching (Candidate Identification C1)

- JD requirements and candidate profiles both enter the review prompt through `untrusted()`
  with `INJECTION_RULES`; the model's JSON is zod-validated.
- A verdict counts only through citations that resolve to the candidate's own stored
  claims; anything else is treated as missing evidence. The score is computed in code.
- Matching never changes a stage, rejects or contacts anyone; it only ranks.

## AI fallback provider (migration 0101)

- The fallback uses only the organisation's own stored key for that provider
  (`ai_provider_credentials`, encrypted); there is still no platform or cross-tenant key.
- A request fails over at most once, and only on provider-side failures. The
  organisation's own monthly AI limit is never bypassed by failing over, and calls
  that force a config (model test, evals) never fail over.
- A third try (2026-12-06, migration 0123), only when the secondary also fails over and only
  for organisations a platform super user switched on (`organizations.ai_third_fallback`,
  set by `setOrgAiThirdFallback` behind `requirePlatformAdmin`, audited
  `platform.org.ai_third_fallback`; off by default): Gemini on Vertex AI, signed in with the
  Vertex service account the organisation stored (Integrations → AI voice, encrypted), else
  the platform's Google Cloud account (`VERTEX_PROJECT`, workload identity). This is the one
  deliberate exception to "no deployment-level AI credential": it is opt-in per organisation
  by a super user, billed to the platform project, and every request is its own
  `ai_usage_events` row. `VERTEX_FALLBACK=off` disables it everywhere.
- Google models go through Vertex AI first (2026-12-06, `resolveVertex`). When an
  organisation's provider (primary or secondary) is Google, every Gemini call (JSON,
  research, agent steps, transcription, embeddings) is sent to Vertex AI, not the
  generativelanguage API-key endpoint, whenever a Vertex route exists: the Vertex service
  account the organisation stored (Integrations → AI voice, encrypted; billed to its own
  Google Cloud project), else, only for organisations a super user switched on
  (`organizations.ai_third_fallback`, audited), the platform's Google Cloud account. Without
  either, its API key is used as before. The model name never leaves the server, and each
  request is still its own `ai_usage_events` row with the tokens Vertex reports.
- Every fallback request is its own `ai_usage_events` row with `served_by_fallback`;
  setting or clearing the fallback is audited (`ai.settings.save`).

## AI field guard (migration 0102)

- After every schema-validated AI answer the gateway compares the model's raw JSON with
  the validated result; a returned field that validation blanked is recorded in
  `ai_field_issues` with its name and value shape only — never the content.
- A CV parse that leaves education empty while the CV names a degree is recorded as
  `missing`. Agent health `skills.ai_fields_lost` turns repeated losses into a serious issue.

## Requisition approval levels and the Aditi switch (migrations 0105–0106)

- Requisition approval levels (`organizations.req_approval_levels`, 1 or 3) are changed only by the organisation owner and recorded as `org.req_approval_levels_changed` in `audit_log`. At one level the server, not the client, moves `pending_dh` to `approved` after checking the department-head role; JD versions are approved only when their requisition is already approved.
- Aditi's on/off switch (`agent_policies` row for `copilot`) is changed only by a platform super user — `saveAgentPolicy` refuses any other caller whose save would flip it, and the change is audited as `agent.policy.updated`.
- An agent workflow's requisition approval level comes only from its published, super-admin-approved version; it is stamped server-side on the workflow's own requisition before the department head decides (never after), and audited as `requisition.approval_levels_set`.

## Workflows-only organisations and run deletion (migration 0107)

- `workflowsOnly` on a workflow profile is set only through the platform super user's apply step (`applyWorkflowProfileCore`, audited `platform.workflow_profile.applied` with the settings); the tenant's `saveWorkflowProfileSettingsCore` refuses the key, so an organisation cannot widen its own access.
- When on, the boundary is server-side: desk conversation start/send refuse, the copilot's `start_agent` refuses, and the orchestrator starts no event or sweep runs for the organisation (follow-up excepted). Hiding the desk chat in the UI is presentation only.
- Rejection batches can be approved in part (`keep`); only listed applications from the gate's own subject are skipped, and the step-up check on rejecting candidates is unchanged.
- `deleteWorkflowRun` is org-scoped, needs the HR head or CBO, cancels the live agent run through `cancelRun` (audited) and records `workflow.run.deleted`; the row is kept (`deleted_at`). Platform `deleteWorkflow` hard-deletes only a never-published, never-run workflow and is refused while any organisation's profile references it.

## Workflow run threads (migration 0108)

- A workflow run's thread (`hiring_conversations.kind = 'workflow'`) is readable by its starter, the organisation owner, and holders of the roles that see the workflow's runs (HR head, CBO, department head, hiring manager, recruiter); every read stays org-scoped through `loadConversation`.
- The thread is read-only: `accessible()` refuses `kind = 'workflow'` for every desk action (message, JD attach, role choice, screening, pool, close, delete, retry, research and the rest) and only the conversation view reads it; `startForThread` also returns without starting. Decisions on the run's request cards go through `decideAgentTask` as everywhere. The workflow engine alone starts its agents, as the run's human principal.
- One thread per run: a partial unique index on `workflow_run_id`; concurrent advances reuse it.
