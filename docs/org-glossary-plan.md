# Organisation thesaurus — design

Status: design, revised 2026-12-05 after the first build was tested on a pilot
tenant's data. Replaces the earlier "requirement glossary" design.

## 1. Why this matters

The thesaurus is how the platform knows what an organisation means by its
words. It is the organisation's — and the platform's — reference book: every
search, ranking, AI review and copilot answer relies on it.

- **Misses are silent.** On the pilot tenant, the copilot answered "20 CVs" for
  Radio Access Network. 113 CVs mention it (112 write only "RAN"). Nobody would
  have known. A missed candidate never shows as an error.
- **It is the organisation's knowledge.** What a consulting HR firm knows about
  its sectors — that RAN is Radio Access Network, that a German _Elektroniker_
  fits a field technician role — lives in senior recruiters' heads today. The
  thesaurus keeps it, and it grows.
- **Every feature leans on it.** Matching, the AI review, the copilot, talent
  pool search and filters, the skills filter on Matching, reports, sourcing.
  If each keeps its own idea of a word, they disagree — and users see it.
- **Cost and quality move together.** Good terms send the right CVs from the
  cheap keyword pass to the paid AI review; bad terms either miss people or pay
  to review noise.

## 2. What the first build got wrong (tested on the pilot tenant)

| Problem                                                   | Seen                                                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Entries were each role's requirement sentences, not terms | "RAN" was one of 41 words under "Telecom domain knowledge"; no entry says RAN = Radio Access Network |
| Related words counted as matches                          | "mobile operator", "network investment decisions" weighed the same as RAN                            |
| Case was lost                                             | "RAN" stored as "ran", so it also matched the verb; "ran the delivery model" was learned as a term   |
| Learning took any phrase                                  | Employers, job titles and durations (removed: 106 of 347)                                            |
| Only matching used it                                     | The copilot and talent pool search had their own terms                                               |

Kept from the first build: per-organisation storage, approve/block with audit,
learning from strong CVs the keyword pass missed, language-scoped translations,
the recall test.

## 3. Decisions (2026-12-05)

| Question                                | Decision                                                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Who builds and owns it                  | The platform. A one-time back-end build per organisation, then it grows automatically as CVs and JDs are added. No recruiter task. |
| Client terms private?                   | The HR head chooses, per client.                                                                                                   |
| Platform learns from all organisations? | Yes (rules in §7).                                                                                                                 |
| What the recruiter sees                 | Nothing new. They shortlist and match; the thesaurus works in the background.                                                      |
| Where first                             | Matching, search, the copilot.                                                                                                     |
| What it is                              | A thesaurus that keeps growing.                                                                                                    |

## 4. The model: a thesaurus

Modelled on the standard thesaurus structure (SKOS): concepts, labels and
relations.

**Concept** — one idea: _Radio Access Network_. Has one preferred label per
language, a sector (telecom, oil & gas, finance…) and a kind (skill, tool,
qualification, certification, job title, domain).

**Labels** — the ways it is written. Each label has a type:

| Type                          | Example                              | Used for matching?                   |
| ----------------------------- | ------------------------------------ | ------------------------------------ |
| preferred                     | Radio Access Network                 | yes                                  |
| abbreviation                  | RAN                                  | yes — **case-sensitive**, whole word |
| synonym                       | radio access networks, radio network | yes                                  |
| translation                   | réseau d'accès radio (fr)            | yes, only in CVs in that language    |
| hidden (misspelling, variant) | Radio-Access Network                 | yes, never shown                     |

**Relations** — between concepts:

| Relation           | Example               | Effect                                                 |
| ------------------ | --------------------- | ------------------------------------------------------ |
| narrower / broader | eNodeB, gNodeB → RAN  | partial evidence (weight to be set by the recall test) |
| related            | mobile operator ~ RAN | context only; never a match                            |
| not the same       | RAN ≠ "ran" (verb)    | blocks a false match                                   |

**Layers** — most specific wins:

1. **Platform**: concepts every organisation starts with (RAN, SAP, PMP, NEBOSH).
2. **Organisation**: its own concepts, labels and decisions; can block a
   platform label.
3. **Client**: a client's own vocabulary, used on that client's roles; private
   or shared as the HR head chooses.

**Requirement links** — each JD requirement is linked to the concepts it
names ("5+ years RAN deployment" → Radio Access Network). The requirement text
stays as written; matching searches the linked concepts.

## 5. One lookup for every feature

`resolve(orgId, text | conceptIds, { clientId?, cvLanguage? })` returns the
concepts found in the text and, for each, the labels to search with — case
rules, language scope and narrower concepts included.

| Caller                                            | Change                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Matching keyword pass                             | Search each requirement's linked concepts instead of the per-role AI word list                         |
| AI review                                         | Told which labels mean the same as the requirement ("RAN = Radio Access Network")                      |
| Copilot                                           | Every CV keyword search expands through the lookup — "RAN" or "Radio Access Network" both find all 113 |
| Talent pool search and the Matching skills filter | Same lookup; one option per concept, not per spelling                                                  |

Acceptance for the pilot tenant: the copilot, matching and talent pool search
each find the same CVs for RAN (113).

## 6. How it is built and grows

**One-time build per organisation (back end)**

1. **Pairs written in CVs and JDs.** Patterns such as "Radio Access Network
   (RAN)" and "RAN (Radio Access Network)" give abbreviation–concept pairs
   without AI guessing. A pair is kept only when the letters follow the
   words' initials (drops "Frankfurt am Main (DE)", "Advanced level (C1)").
   Counted across the pool; a pair seen in several documents is trusted.
   Pilot tenant, first pass: FAT (Factory Acceptance Tests, 23 CVs), RCA,
   SAS (Substation Automation System), DTB (Dead Tank Breaker), SLD, CCNA,
   PMP, NOC.
2. **Concepts in requirements.** Each open role's requirements are linked to
   concepts (AI, validated; new concepts created where needed).
3. **Platform layer.** Shared concepts are attached.
4. **Languages.** Translations for every language at least 3 of the
   organisation's CVs are written in.

**Continuous growth**

| Trigger                                                      | What happens                                          |
| ------------------------------------------------------------ | ----------------------------------------------------- |
| New CV parsed                                                | Read its pairs; note new skills/terms; count evidence |
| New or edited JD                                             | Link its requirements; create missing concepts        |
| AI review rates a CV strong that the keyword pass ranked low | Its words for the requirement become suggested labels |
| A new language reaches 3 CVs                                 | Translations added                                    |
| A recruiter searches a word that is not in the thesaurus     | Recorded as a candidate term                          |

**What can never become a label:** employers, clients, places, people, job
titles used as skills, durations, dates, numbers, verbs and common words.

**Trust levels**

| Level                                                               | Used for matching?                  |
| ------------------------------------------------------------------- | ----------------------------------- |
| Platform or organisation-approved                                   | yes                                 |
| Strong evidence (pair seen in ≥3 documents, or AI review confirmed) | yes                                 |
| Weak suggestion                                                     | no — waits for evidence or a person |
| Blocked                                                             | never                               |

The HR head can review, approve, block or add on the Glossary page; this is
oversight, not a required step.

## 7. Platform learning across organisations

- Only **concepts and labels**, never CVs, candidates, clients' names or any
  text from a document.
- A label joins the platform layer only when it is seen independently in
  **≥3 organisations**, or is approved by a platform admin.
- **Client-private** labels (HR head's choice) never leave the organisation.
- An organisation can block any platform label for itself.
- Each organisation's terms stay in its own region (EU data-residency plan).

## 8. Precision guard-rails

- Abbreviations match case-sensitively and as whole words (RAN, not "ran").
- Related concepts never count as a match.
- A language's labels count only in CVs written in that language.
- Narrower concepts count as partial evidence, not full.
- Every match records which label matched, so it can be explained and audited.

## 9. How we know it works

A standing recall test per organisation, run after every build and weekly:

1. **Fixed searches.** For the pilot tenant: RAN must find 113 in the copilot,
   matching and talent pool search alike.
2. **Matching recall.** Of CVs the AI review rated ≥ 60, the share the
   keyword pass sends for review — must not drop.
3. **Cost.** AI reviews per good CV found — must not rise.
4. **Noise.** Sample of matched labels checked for employers, titles and verbs
   — must be zero.

## 10. Data model (sketch)

- `thesaurus_concepts` (id, org_id null = platform, client_id, sector, kind,
  status, private)
- `thesaurus_labels` (concept_id, org_id, client_id, text, text_norm, lang,
  type, case_sensitive, trust, evidence_count, source, decided_by, decided_at)
- `thesaurus_relations` (from_concept, to_concept, type, org_id)
- `requirement_concepts` (requisition_id, requirement, concept_id, strength)
- `thesaurus_evidence` (label_id, document kind, count) — counts only, no text

The first build's `glossary_*` tables (migration 0117, never released) are
replaced.

## 11. Phases

| Phase | Scope                                                                                                                       | Done when                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1     | Model, one lookup, pairs from CVs/JDs, requirement links, case-sensitive abbreviations; one-time build for the pilot tenant | RAN test passes in matching                  |
| 2     | Copilot and talent pool search use the lookup                                                                               | RAN test passes in all three                 |
| 3     | Continuous growth on new CVs/JDs; learning from misses with the noise filter                                                | New documents add labels with no manual step |
| 4     | Platform layer across organisations; client-private terms                                                                   | A label seen in 3 organisations is shared    |
| 5     | Languages and narrower-concept weights tuned by the recall test                                                             | Recall and cost targets met                  |

## 12. Still open

- How much a narrower concept counts (eNodeB for RAN): set by the recall test.
- Starting platform concepts: built from organisations' own documents only, or
  also seeded from published skill lists.
- Whether job titles become concepts of their own for title search (never as
  skill labels).

## 13. Phase 6 — platform starter packs, sense by sector, language levels (2026-12-07)

**Why.** A staffing customer's terminology note (IT, telecom, AI, cloud,
security, automotive/semiconductor, ERP, QA, project/service management, plus
employment type, availability, work authorisation, language level, work mode)
showed two platform gaps, not one tenant's: a new organisation, or a new sector
inside one, has no trusted labels until its documents show a pair three times;
and one abbreviation can mean different things in different sectors. They also
said one fixed glossary cannot serve every vacancy — so packs are a shared
start that every organisation can block or extend, never a fixed list.

**What ships.**

1. **Starter packs** (`src/lib/thesaurus-packs.ts`): sector packs of concepts
   with full names, abbreviations and synonyms, plus a spoken-languages pack
   (names in English and as the language writes itself). Seeded at the platform
   layer (org_id null, source `platform`, approved) by the thesaurus sweep once
   per process (`packs.server.ts`, `PACKS_VERSION`) or by
   `bun scripts/thesaurus-packs.ts`. Idempotent; growing a pack is adding
   entries. Starting set answers §12: published names, reviewed in code.
2. **One lookup sees both layers.** `conceptByLabel` looks in the
   organisation's labels first, then the platform's, minus any label the
   organisation blocked. Requirement linking and pair mining reuse a platform
   concept and add the organisation's own labels on top of it. A person adding
   a term for a concept the platform knows extends it instead of copying it.
3. **The organisation stays in charge.** The Glossary lists platform labels; an
   approve or block on one is stored as the organisation's own copy
   (`copyPlatformLabels`, audited), so it never changes another
   organisation's vocabulary. The concept index and fact builder skip platform
   labels the organisation blocked.
4. **Sense by sector.** When two concepts share an abbreviation in any case
   (SOC: security operations centre / SoC: system on chip), the concept index
   keeps a sector's sense for a CV only when that CV shows another concept of
   the same sector by an unshared word. Search resolves a shared platform
   abbreviation to the sense the organisation's CVs show most; none shown, no
   guess.
5. **Language level as a fact, read by AI.** No text patterns: a CV's
   language lines (found by the thesaurus's language labels) go to the model,
   ten CVs per call (`language-levels.server.ts`, feature `language_levels`),
   which answers a CEFR code per language in whatever words or language the
   CV uses; the language is placed on its concept through the thesaurus and
   stored as `lang_level` (migration 0128). The JD parser returns CEFR codes;
   older stored JD level words are mapped once by the model. Matching attaches
   the JD's level to the requirement naming that language (or adds the
   language as a must-have) and compares the two numbers: a CV stating a lower
   level fails, a CV stating none is left to the review.

Availability (notice period), work authorisation, relocation and work mode
already are candidate and requisition fields; the packs give their wording
(EU Blue Card, Blaue Karte, work permit) one concept each so search finds them.

**Checked on a copy of the local database:** 132 platform concepts / 342
labels seeded, second run adds none; VoLTE ↔ Voice over LTE, ITIL, EU Blue
Card ↔ Blaue Karte resolve in search; 25 IT, 18 PM, 16 cloud and 15 AI CVs
pick up pack concepts on rebuild; a security CV keeps SOC as the operations
centre while a chip CV's SOC is dropped; "Tamil (Native)", "German C1",
"French (basic)" stored as levels 6, 5, 2 (first build; since replaced by the AI reader — local Manning copy: 40 CVs read in 4 calls, "SERBIAN - native | ENGLISH C2 | GERMAN C1" and "Languages spoken fluently: English, German…" read correctly; a German C1 JD: 10 CVs meet it, 6 state lower, 24 left to review); a block on a platform label applies
to that organisation only and an approve restores it.

**Follow-up (same day).** The JD's structured languages reach matching by concept (`withJdLanguages`), and the AI review sees each language with its level. A **talent-acquisition** pack (sourcing, Boolean search, screening,
qualification, shortlisting, submission, interview coordination, onboarding,
full-cycle recruiting, ATS, RPO…) lets staffing firms search for recruiters
like any other skill. Recruitment _stages_ are the pipeline's own and are not
vocabulary.

**Org duplicates of platform concepts (2026-12-08).** An organisation's own
concept that is the same idea as a platform concept ("Business Support
System" / "Business Support Systems") split CVs between the two, and search
could land on an organisation concept through a suggested label it may not
search with (SLA found no terms). Now: search follows only usable labels;
`adoptPlatformConcepts` puts pairs that share a label to the model (feature
`thesaurus_link`), merges a same pair into the platform concept (labels,
requirement links, CV index rows and competencies move; a person's decisions
kept) and records a different pair as `not_same` so it is asked once. Runs in
the thesaurus sweep and the one-time build. Local Manning copy: 132 merged, 23
kept apart (Engine vs Electronic Control Unit, Base Station Subsystem vs
Business Support Systems); the 30 MoM pairs' average overlap 68.6% → 88.0%
(packs) → 97.3%; search hits +24.2%, matching keyword hits +32.6% against
the pre-pack state; recall gate passed, noise 0, matching recall 467/545
(was 468, within slack).

**Next (phase 4 above):** labels an organisation's documents prove in ≥3
organisations join the platform layer, so packs keep growing from use.
