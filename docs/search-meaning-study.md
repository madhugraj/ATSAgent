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

## 6. Step 1 results (competencies), 2026-12-05 — partial

Run on 1,068 of 1,515 CVs; the remaining 447 failed when the AI provider's
monthly spend cap was reached. Results are therefore partial.

|                      | Good CVs sent for review (of 545) |   AI reviews | Missed CVs recovered (of 129) |
| -------------------- | --------------------------------: | -----------: | ----------------------------: |
| Without competencies |                               416 |        2,305 |                             0 |
| With competencies    |                               444 | 2,744 (+19%) |                            35 |
| Demonstrated only    |                               442 | 2,714 (+18%) |                            32 |

The recall gate fails on cost: reviews per good CV 6.18 against 5.59 (+10.6%,
budget 10%). Not merged into the combined branch. Next: finish the 447 CVs
once the cap allows, then let a competency count as partial evidence on the
must-have bar instead of a full hit, and re-measure.
