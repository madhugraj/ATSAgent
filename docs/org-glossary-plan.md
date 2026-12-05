# Organisation glossary and multilingual search — design

Status: **draft for review** · No code before sign-off.

## 1. Problem

Recruiters, and consulting / staffing firms most of all, search large global
pools with JDs and CVs that say the same thing in different words:

- **Abbreviations and shorthand** — technical (a network, tool or standard) and
  non-technical (grade codes, internal titles, client-specific labels).
- **Languages** — the same capability written in the CV's own language, or a
  local job title, while the JD is in English.
- **Imprecise JDs** — requirements left out or padded in, so matching looks for
  the wrong things in the first place.

A strong CV that never surfaces is the costliest failure: nobody sees it, so
nobody knows it was missed. This is a platform problem, not one tenant's.

## 2. What exists today (from the code)

| Piece                                                                                                                                             | Where                                                                                                             | Limit                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Organisation ontology: domain → capability families → skills → roles, learned from 18 months of requisitions and the pool, seeded by domain packs | `src/lib/org-ontology.ts`, `src/server/org-ontology.server.ts`                                                    | Knows _what_ a skill is, not _how it is written_. Packs: tech, healthcare, manufacturing, BFSI, general only                |
| Master data skills                                                                                                                                | `master_items` (`kind = 'skill'`)                                                                                 | Flat names, no surface forms. `kind = 'client'` exists                                                                      |
| Per-role requirement expansion (up to 8 synonyms / abbreviations / related terms)                                                                 | `expandSkills` in `src/server/agents/talent-search.server.ts`, cached per role in `profile_match_runs.expansions` | English only, per role, thrown away — nothing learned or shared                                                             |
| Keyword pass over the whole pool, then AI review down a growing reach                                                                             | `runRequisitionMatch` in `src/server/candidates/profile-match.server.ts`                                          | A CV written in another language rarely hits the keyword pass, so it may never reach the AI review that would understand it |
| CV language detection                                                                                                                             | `src/server/candidates/cv-language.ts`                                                                            | Function-word counts for **en, de, fr, es, it, pt, nl only**; non-Latin scripts and most world languages are not detected   |
| Vector / semantic search                                                                                                                          | —                                                                                                                 | Not present (no pgvector)                                                                                                   |

## 3. Design: one term graph, three layers

### 3.1 Concept and surface form

- **Concept** — one capability, normally an ontology skill node ("Radio access
  network", "Project controls", "Registered nurse"). Has a domain and a family.
- **Surface form** — one way it is written:
  - `term` (normalised lower-case, original kept for display)
  - `lang` (BCP-47, e.g. `en`, `de`, `ar`)
  - `form`: `abbreviation | synonym | translation | local_title | product | spelling`
  - `contexts`: domains / families where this form means this concept (short
    forms are ambiguous across industries)
  - `source`: `platform | ai_expansion | learned_miss | ingest_mining | person`
  - `status`: `suggested | approved | blocked`
  - `evidence`: how many times it was seen / confirmed (no candidate data)

### 3.2 Layers (most specific wins)

| Layer                               | Owner                    | Holds                                                                                                                                                                                            |
| ----------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Platform packs**, one per sector  | Us (curated)             | Standard abbreviations, translations and titles for telecom, energy, construction, healthcare, tech, BFSI… An organisation switches on the packs it recruits in (a consultancy may take several) |
| **Organisation**                    | Tenant (HR head / owner) | Its own shorthand, approvals of suggestions, **blocks** ("never expand X")                                                                                                                       |
| **Client** (within an organisation) | Tenant account teams     | One end client's grades, internal titles and labels — kept apart from other clients'. Keys on `master_items` `kind = 'client'`                                                                   |

Resolution for a search: client → organisation → enabled packs, with blocks
at any layer removing a form below it.

### 3.3 One resolver

`resolveTerms({ orgId, clientId?, roleContext, terms, languages })` returns, for
each requirement, the concepts it maps to and their approved surface forms in
the requested languages. Every search path uses it: profile matching (keyword
pass), talent search, sourcing, the JD gap check (§5), the copilot's search.
No path keeps its own synonym list.

`languages` = the languages actually present in the organisation's pool
(from detection, §4.3), so expansion targets what is there.

## 4. Recall: finding the CV whatever its words or language

### 4.1 Phase 1 — glossary-backed expansion

Keyword pass expands through the resolver instead of a one-off AI call.
Each role's AI expansion is **kept** as `suggested` organisation entries.

### 4.2 Phase 2 — learn from misses (strongest signal)

When the AI review rates a CV strong but the keyword pass ranked it low, the
terms in that CV's cited evidence for the requirement are the missing surface
forms ("met via 'Funkzugangsnetz'"). Record them as `learned_miss`
suggestions with the training capture (`captureFeedback`, consent-gated,
never blocking). A person approves; repeated misses can auto-approve inside
the organisation layer only.

### 4.3 Phase 2 — language coverage

- Extend detection beyond seven European languages: script detection
  (Arabic, Devanagari, CJK, Cyrillic…) plus a broader function-word set, or a
  one-time AI label at ingest where the deterministic check is unsure.
- Multilingual forms for the pool's languages, generated once per concept per
  language and kept (not per role).
- **Safety net**: a CV not in the JD's language that shows _any_ domain signal
  is guaranteed an AI review instead of being dropped by the keyword pass.

### 4.4 Phase 4 — concept index at ingest

At ingest, tag each CV with the concept ids it evidences (with the citing
passage). Search becomes concept → CVs, independent of language and wording.
This is what scales to large global pools; expansion alone chases spellings.
Tags reference the candidate, so erasure cascades. Optional later: a
multilingual embedding index (pgvector) as a third recall net.

## 5. Imprecise JDs

- **JD gap check** on import / draft: suggests requirements the role usually
  implies but the JD omits (from the ontology's role profiles and the
  organisation's past roles), and flags likely padding. A person accepts or
  rejects each; nothing changes the JD silently.
- **Learn from decisions**: after a few shortlist decisions, show what the
  chosen people share that the JD does not ask for, and offer to add it.

## 6. Precision guard-rails

Over-expansion is the main risk: more found, more of them wrong.

- `contexts` on every short form; an abbreviation expands only inside its
  domains / role families.
- Blocks at organisation and client layer.
- Expanded matches score lower in the keyword pass than literal ones; the AI
  review (which reads the passage) stays the judge.
- Every phase passes the evaluation gate (§8) on precision as well as recall.

## 7. Governance, privacy, cost

- **Tenant isolation**: organisation and client layers are scoped by
  `org_id` with `requireOrg` and explicit predicates, like every table.
- **Cross-tenant promotion** to a platform pack: only bare terms, never
  candidate data or client names; only from organisations that opt in; only
  after our review; a term must be approved independently by several
  organisations.
- **Audit**: approvals, blocks and pack changes write `audit_log`.
- **AI calls** go through the gateway with new `AI_FEATURES` slugs
  (`glossary_expand`, `glossary_mine`, `cv_concepts`), recorded in
  `ai_usage_events` and `training_inferences`. Untrusted CV / JD text enters
  prompts only via `untrusted(...)`.
- **Cost**: expansion per concept per language is once, not per role. Concept
  tagging (phase 4) is one call per new CV — estimate per tenant before
  enabling, behind an organisation setting.
- **Agents**: tools that read the glossary are read-only; any agent that
  proposes entries uses `propose_` and a person approves (manifest version
  bump, evals).

## 8. How we know it works (acceptance gate)

Confidence is measured per tenant, not asserted.

1. **Labelled set**: for 10–20 real roles of a pilot tenant (
   first), recruiters mark the CVs they consider good — deliberately including
   non-English CVs and CVs using shorthand.
2. **Metrics**, before and after each phase:
   - recall of the marked-good CVs within the AI review reach and the top 50;
   - precision of the top 50 (share a recruiter would keep);
   - misses by cause: language, shorthand, JD gap, extraction (scanned CVs).
3. **Gate**: a phase ships only if recall rises and precision does not fall.
   The set lives under `scripts/evals/` and runs in CI on fixtures.

Expected outcome (to be confirmed by the gate):

| Case                                                      | Expected confidence                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------- |
| Same-language abbreviations and synonyms                  | High                                                                      |
| Other-language CVs with local terms (after concept index) | Medium–high; weakest on scanned CVs, rare languages and non-Latin scripts |
| Imprecise JDs                                             | Medium — a person stays in the loop by design                             |

## 9. Data model (sketch)

- `glossary_concepts` — `id`, `org_id` (null = platform), `pack` (sector, for
  platform rows), `ontology_key`, `label`, `domain`, `family`.
- `glossary_forms` — `id`, `concept_id`, `org_id` (null = platform),
  `client_id` (null = organisation-wide), `term`, `term_display`, `lang`,
  `form`, `contexts` text[], `source`, `status`, `evidence`, audit columns.
  Unique on (`org_id`, `client_id`, `concept_id`, `lang`, lower(`term`)).
- `organization_glossary_packs` — enabled packs per organisation.
- Phase 4: `candidate_concepts` — `candidate_id`, `org_id`, `concept_id`,
  `version_id`, `passage`; cascades on candidate erasure.

Migrations follow `drizzle/pg-migrations` numbering and are idempotent; the ER
diagram is regenerated.

## 10. Phases

| Phase | Scope                                                                                                                                                | Gate                                                       |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **0** | This doc signed off; labelled set collected with the pilot tenant                                                                                    | Baseline metrics recorded                                  |
| **1** | Data model, resolver, keep per-role expansions, organisation glossary page (Master data: approve / reject / block / add), matching uses the resolver | Recall ≥ baseline, precision ≥ baseline                    |
| **2** | Learn from misses; wider language detection; multilingual forms for pool languages; safety-net review for other-language CVs                         | Recall up on non-English and shorthand misses              |
| **3** | Client layer; sector packs (telecom, energy, construction first); JD gap check; learn-from-decisions                                                 | Precision holds with packs on                              |
| **4** | Concept index at ingest (behind a setting, cost estimate first); cross-tenant promotion; optional embeddings                                         | Recall on the full labelled set; cost per CV within budget |

## 11. Open questions

1. Who approves organisation glossary entries — HR head only, or recruiters
   with HR-head review?
2. Should repeated learned misses auto-approve at the organisation layer, or
   always wait for a person?
3. Pack priority after telecom / energy / construction?
4. Which pilot tenant roles and recruiters build the labelled set, and when?
5. Concept tagging cost ceiling per tenant per month?
