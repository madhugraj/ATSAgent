# Why matching still misses good CVs — study and design

Status: study done 2026-12-05 on the pilot tenant (local copy); design proposed,
not built.

## 1. The study

Of 545 CVs the AI review rated good (≥ 60) across 10 roles, the keyword pass
sends **416** for review and misses **129**.

| Why the 129 are missed                                      | CVs |
| ----------------------------------------------------------- | --: |
| Near miss: 2 of 5 (or 3 of 7) must-haves found, bar is half |  91 |
| The AI found a must-have that no keyword found              |  31 |
| Not in the role's pool                                      |   4 |
| CV in another language                                      |   3 |

In both large groups the cause is the same: a must-have the CV meets but that
shares no word with the requirement. Across the 129 CVs, 294 such requirement
misses:

| Kind of requirement                                                  |    Misses | Examples                                                                                                                                                                   |
| -------------------------------------------------------------------- | --------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Competency shown by what they did**                                | 237 (81%) | B2B sales acumen (51), outbound outreach (39), multi-vendor management (30), working autonomously (29), transformation programmes (27), senior stakeholder management (25) |
| **Fact derived from the CV** (years, degree, language, availability) |  39 (13%) | "BSc" met by "Bachelor's Degree in Electrical Engineering"; "2 years in telecoms" met by "RAN Engineer 08/2022 – 11/2023"; "24/7 shifts" met by "weekly on-calls"          |
| **Vocabulary** (a thesaurus can fix)                                 |   18 (6%) | "Englisch" for English                                                                                                                                                     |

**A thesaurus can fix about 6% of what is left.** The rest needs the platform to
understand what a person did, not which words they used.

Lowering the bar does not solve it: at 40% of must-haves, matching finds 509
good CVs but AI reviews more than double (4,896 against 2,305).

## 2. Regex matching is fragile

Abbreviations are matched by a word-bounded, case-sensitive pattern at search
time. On the pilot tenant's CVs:

| Abbreviation | Whole word | Glued or plural (vRAN, RANs) | In an ALL-CAPS line | Hyphenated (O-RAN, AI-driven) |
| ------------ | ---------: | ---------------------------: | ------------------: | ----------------------------: |
| RAN          |        112 |                           64 |                   6 |                            37 |
| IT           |        495 |                          116 |                  64 |                            36 |
| SAP          |        248 |                            7 |                  42 |                            14 |
| AI           |        398 |                           78 |                  11 |                           181 |

- **Missed forms:** plurals (RANs) and glued variants (vRAN, Cloud RAN written
  CloudRAN) never match.
- **False hits:** in shouted headings ("WHAT IT TAKES") case no longer
  separates the abbreviation from the word.
- **Wrong concept:** O-RAN counts as RAN, though it is a narrower thing.
- **Cost and drift:** every search re-scans every CV with a regex; each caller
  can build its pattern differently.

## 3. Design

### A. Concept index built once per CV (replaces search-time regex)

When a CV is parsed (and when the thesaurus changes), resolve every concept
mention once into `cv_concepts` (candidate, concept, matched label, strength,
evidence claim, count):

- tokenise with case, line and section context;
- plurals, hyphenated and glued forms resolve to their concept, or to a
  narrower one (O-RAN, vRAN) when the thesaurus has it;
- an ambiguous abbreviation is decided by the other concepts in the same CV
  (PR next to Git and code review = pull request);
- shouted text never makes a case-sensitive hit on its own.

Search, matching, the copilot and the Talent pool then read the index: one
answer, explainable ("matched 'vRAN' → Radio Access Network, narrower"), and
no regex at query time.

### B. What a person did → competencies (the meaning layer)

At CV parse, the existing claim extraction also derives **competencies shown
by experience**, each a thesaurus concept with strength `inferred` and the
passages that show it:

- "Account Executive, enterprise SaaS, closed €2M new logos" → B2B sales,
  new-business selling;
- "Ran a 3-year network transformation across Ericsson and Nokia" →
  transformation programmes, multi-vendor management.

Requirements are already linked to concepts, so a competency requirement
matches the inferred concept. Inferred evidence counts less than demonstrated
(the existing strength weights), and every hit cites its passage. Cost: one AI
call per CV once, not per role.

### C. Facts computed from the CV

From the parsed experience and education, compute per CV: years per domain,
degree level and field, languages and level (any language's spelling),
graduation date, shift / on-call history. Requirements of these kinds are
checked by rule against the facts instead of keywords.

### D. Narrower and broader concepts

Relations (eNodeB, O-RAN → RAN) count as partial evidence, weighted by the
recall test.

## 4. How we know it works

Extend the recall gate:

- the 129 missed good CVs become a standing test set — share recovered;
- reviews per good CV must not rise more than 10%;
- index agreement: search, matching, copilot and Talent pool return the same
  CVs for every fixed search (already gated).

## 5. Order

| Step | Scope                                                  | Expected effect on the 129                        |
| ---- | ------------------------------------------------------ | ------------------------------------------------- |
| 1    | B — competencies at CV parse, matched through concepts | most of the 237 competency misses                 |
| 2    | C — computed facts (years, degree, language, shifts)   | most of the 39 fact misses                        |
| 3    | A — concept index replaces search-time regex           | precision and consistency; removes regex failures |
| 4    | D — narrower-concept weights                           | remaining domain misses                           |

Each step lands behind the recall gate and must not raise cost by more than 10%.

## 6. Step 1 results (competencies), 2026-12-05

Competencies derived for all 1,516 CVs of the pilot tenant (one AI call per
CV; about $0.004 per CV). A must-have met only by a competency counts as **half
a hit** toward the review bar and ranks at 0.6 of a claim of the same strength
(`DERIVED` in profile-match.server.ts).

| Competency weight on the must-have bar | Good CVs sent for review (of 545) | AI reviews | Reviews per good CV |
| -------------------------------------- | --------------------------------: | ---------: | ------------------: |
| Not used (baseline)                    |                               415 |      2,318 |                5.59 |
| Full hit                               |                               465 |      2,960 |       6.37 (+14%) ✗ |
| Demonstrated only, half hit            |                               453 |      2,737 |          6.04 (+8%) |
| **All, half hit (shipped)**            |                           **460** |  **2,814** |    **6.12 (+9.5%)** |
| All, third of a hit                    |                               415 |      2,258 |                5.44 |

The recall gate passes. Fixed searches compare the two word paths only; a
competency hit is the meaning layer and is reported apart.

What is still missed (85 good CVs): mostly facts derived from the CV (years
per domain, degree level, shift history) and narrower concepts — steps 2–4.

## 7. Concept index (step A), 2026-12-05 — built, not switched on

Built: `candidate_terms` (the AI names, once per CV version, the skills, tools,
domains and qualifications each claim shows) and `candidate_concepts` (those
terms resolved to thesaurus concepts, plus competencies). The resolution runs
without AI: the whole pilot tenant rebuilds in about 1 second, so every
thesaurus change can reach every CV at once. Search (`keywordSql`, Talent pool
filter) and matching can read it; both stay on words until the index passes
the recall gate (`INDEX_SEARCH`, `MATCHING`).

Pilot tenant, 1,512 CVs indexed (AI cost $5.84):

| Matching path | Good CVs sent for review (of 545) | AI reviews |
| ------------- | --------------------------------: | ---------: |
| Words (live)  |                               460 |      2,814 |
| Index only    |                               241 |        582 |
| Both          |                               461 |      2,904 |

**Why the index alone finds less:** the AI named 50,891 distinct terms; only
4,007 (8%) equal a thesaurus label, so a CV term such as "RAN optimisation"
does not reach the requirement's concept "Radio Access Network". The gap is
term → concept resolution, not reading the CV.

**Next:** resolve terms to concepts by meaning — link each distinct unresolved
term once to the requirement concepts (AI in batches, or embeddings once the
gateway supports them), store the links as thesaurus labels, rebuild, and
re-measure. Switch search and matching to the index together when it finds
at least what words find within the 10% review budget; then retire the
search-time regex.

## 8. Meaning links (embeddings), 2026-12-06 — built, behind a switch

The AI gateway now embeds text (`aiEmbed`, feature `term_embed`, ledger row
per request; the provider's embedding model is discovered from its own model
list). pgvector stores one vector per distinct CV term and per concept
(migration 0121). Each term links to its nearest concept by cosine similarity
(HNSW index; 50,891 terms linked in 52 s, no AI); the index rebuild counts a
link above `MEANING.bar` (0.85) as a hit. One-time cost on the pilot tenant:
about 208,000 embedding tokens (cents). New CVs: embed only new terms.

| Path                      | Good CVs found (of 545) | AI reviews | Reviews per good CV |
| ------------------------- | ----------------------: | ---------: | ------------------: |
| Words (live)              |                     460 |      2,814 |                 6.1 |
| Index, labels only        |                     241 |        582 |                 2.4 |
| Index + meaning, bar 0.80 |                     280 |        692 |                 2.5 |
| Index + meaning, bar 0.85 |                     273 |        658 |                 2.4 |
| Words + index (bar 0.85)  |                     461 |      2,945 |         6.4 (fails) |

Where the index still misses what words find (817 must-have hits):

- **Facts, not concepts** — "10+ years in Telecom/IT", "2 years in a
  telecommunications environment", "3-shift 24/7": need computed years per
  domain and shift history (step C).
- **Requirements with no linked concept** — 19% of the misses.
- **Loose word hits** — part of words' lead is matches that are not evidence
  (a TOGAF architect counted for "customer-facing"; "MS Office" hit by a line
  about CloudRAN projects); the AI review then rates the CV on everything else.

Switch (on by default since §9; `CONCEPT_INDEX=off` reverts): search (`keywordSql`,
Talent pool filter) and matching read the index alongside words.

Next: computed facts (years per domain, shifts, degree) from the parsed CV;
concepts for every requirement; then re-measure index-only against words.

## 9. The organisation ontology on concepts, 2026-12-06 — behind the switch

The Talent Brain's 3D ontology reads the same concepts as matching and search
when `CONCEPT_INDEX=on` (`src/server/ontology/concept-ontology.server.ts`):

- **Skills** are concepts; demand counts requisitions whose requirements link
  to the concept, supply counts candidates whose CVs show it.
- **Families** are grouped by meaning — spherical k-means over the concept
  vectors already stored for the meaning links, seeded deterministically, named
  after the most used central domain concept. Languages and qualifications are
  families by kind. No word list per industry.
- **Every skill** (2,879 on the pilot tenant) is searchable by any of its
  labels; the map draws the 12 most used per family and brings in any other
  when picked.

Pilot tenant: 9 families, built in about 0.7 s, no AI call. RAN (alias of
Radio Access Network) now finds 95 candidates — before, it was cut by the
top-8-per-family limit and the word-pattern families.

Known gaps: the thesaurus has no broader/narrower relations yet, so families
are one level deep; some families are named after a tool (Linux, Microsoft
Excel) when no domain concept sits at the centre; duplicate concepts such as
"Radio Access Network (RAN)" next to "Radio Access Network" are glossary work.

**Search by meaning (same day).** Typed text is embedded once through the
gateway (`term_embed`, cached 10 minutes) together with the words the
organisation's CVs use alongside it in the same claims, and matched to the
nearest concepts (floor 0.6); the CV words containing it are listed with their
linked concept. An abbreviation alone embeds poorly ("RAN" bare: nearest
"computer-assisted translation"); with its CV context: Radio Access Network
0.84. "LSTM" → Deep Learning, Machine Learning, Neural Networks; "RNN" → CNN,
Neural Networks. RNN and LSTM are still not concepts of their own — glossary
work (terms in CVs with no concept should be proposed as concepts).

**CV words with no concept become concepts (same day).** The glossary's skill
grouping (`groupSkills`, feature `thesaurus_link`) read only CVs' skill lists.
It now also reads the terms the AI named in CVs' claims (`candidate_terms`)
that nothing resolves — in at least 2 CVs, no label spells them, no meaning
link reaches the bar — and files them like any skill: one standard name, its
spellings and abbreviations (RNN → Recurrent Neural Network), ordinary words
hidden. The sweep then embeds the new concepts and rebuilds the concept index,
so search, matching and the ontology see them at once.

## 9. One search path everywhere, 2026-12-06 — switched on

**Decision:** search, the Talent pool, Aditi, matching and the organisation map
read **words and the concept index together** (a hit either way) by default.
`CONCEPT_INDEX=off` falls back to words only.

Pilot tenant, 545 CVs the AI review rated good:

| Path                        | Good CVs found | AI reviews | Reviews per good CV |
| --------------------------- | -------------: | ---------: | ------------------: |
| Words                       |            461 |      2,889 |                6.27 |
| Index only (§8)             |            269 |        657 |                2.44 |
| Index only, with label pass |            326 |        855 |                2.62 |
| **Words + index (shipped)** |        **461** |  **3,028** |    **6.57 (+7.3%)** |

The cost is measured against 6.12, accepted when competencies shipped (§6); the
recall gate baseline is re-accepted at this state.

**Label pass (migration 0124):** the index rebuild also records a requirement
concept's own label found as a whole phrase in a claim or in the CV text and
skills list (source `label`; a CV-text hit has no claim and weighs like words'
text-only hit). No AI, one hash lookup per word sequence: the whole tenant
rebuilds in about 9 s.

**Agreement:** the recall gate's matching side now reads the requirement's
concept as search does (it measured words only before). Search, Aditi's CV
count and the Talent pool return identical CVs for 17 fixed searches (RAN,
LSTM, RNN, K8s, CI/CD, …).

**Why index alone still finds less:** of the remaining must-have hits words
make and the index does not, 159 are spoken-language requirements (languages
are facts, not index concepts) and most of the rest are loose word hits that
are not evidence ("project", "engineering", "24", "go", "design", "safe"), or
labels the glossary hides as too ambiguous alone ("Agile"). Closing that gap
means computed facts (languages, years per domain, shifts) — the next step —
not copying words' loose hits into the index.

## 10. Facts computed from the CV, 2026-12-06 — shipped

`candidate_facts` (migration 0125), rebuilt with the concept index, no AI
(`src/server/candidates/cv-facts.server.ts`, about 3 s for the pilot tenant):

- **Years per field:** months in dated roles (97% of role claims carry dates)
  whose title, employer, passage or terms show the field or a close concept
  (concept vectors ≥ 0.75: a RAN Engineer role counts for Telecommunications);
  plus total years.
- **Degree level** from education (1 bachelor, 2 master, 3 doctorate).
- **Shift / 24/7 / on-call** work in the CV.
- **Spoken languages:** language concepts already in the index.

A requirement's rule is read from its text and linked concepts ("10+ years in
Telecom/IT" → ≥ 10 years in Telecommunications or IT; "Fluent German and
English" → both languages; "3-shift 24/7" → shift work). A met fact counts
half toward the must-have bar, like a competency.

Recall gate, each kind alone then the shipped set (words + index):

| Fact kinds checked             | Good CVs found | AI reviews |
| ------------------------------ | -------------: | ---------: |
| None (§9)                      |            461 |      3,028 |
| Years                          |            462 |      3,080 |
| Languages                      |            467 |      3,211 |
| Degree                         |            463 |      3,472 |
| Shifts                         |            461 |      3,052 |
| **Years + languages + shifts** |        **468** |  **3,286** |

Degree is stored but not checked: nearly every CV meets "a degree", so it
bought 2 good CVs for 444 reviews. The shipped set passes the gate against the
§9 baseline (+6.9% reviews per good CV); the baseline is left there so later
changes cannot creep. Index alone with facts: 353 of 545 good CVs, 994 reviews.
