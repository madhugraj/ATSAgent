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
