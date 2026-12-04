# CV templates — convert a raw CV into a client's format (scope)

Status: M1–M5 built 2026-12-02 (`feat/cv-templates`, PR #149; `feat/cv-templates-m4m5` stacked). A **platform feature**, available to every
organisation — not built for one client. Each organisation brings its own CV
templates; the platform ships a few stock ones. Manning Global is the first
pilot, nothing in the code is specific to them.

## The ask

In any organisation, a recruiter picks a candidate's raw CV and gets it back
in that organisation's own CV format (or a platform stock format) — same section order, headings, letterhead,
footer, fonts — as a PDF and Word file ready to send to their client.

## What exists today

| Piece                                                                                                                       | Where                                                                 | Reuse                                           |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Content templates (`linkedin_post`, `jd`, `job_card`, `offer_letter`), import from a sample file, default per kind, audited | `src/lib/templates.server.ts`, `templates.functions.ts`, `/templates` | Add a `cv` kind on the same rails               |
| Branded JD PDF / Word export (`docx`)                                                                                       | `src/lib/jd-docx.ts`                                                  | Same renderer pattern for CVs                   |
| Parsed CV text per version                                                                                                  | `candidate_cv_versions.parsed_text`                                   | Input to the rewrite                            |
| CV parsing / claim extraction AI features                                                                                   | `resume_parse`, `cv_claims_extract` in `src/server/ai-usage.ts`       | Structured facts to fill the template           |
| Tenant capabilities gate nav, routes, server fns, agent tools                                                               | `src/lib/capabilities.ts`                                             | New capability so it can be switched on per org |

Missing: a `cv` template kind, a "rewrite into template" step, a CV
renderer, a place in the UI to run it, and an agent tool.

## Design

1. **`cv` template kind.** Config (zod): ordered `sections` (key, heading,
   e.g. Summary, Key skills, Experience, Education, Certifications),
   per-section rules (bullets vs prose, max items, date format), header
   fields to show (name, role, location, notice period, current/expected
   CTC — each on/off), letterhead/footer lines, accent colour, font,
   logo, and an **anonymise** switch (hide contact details, optionally the
   name → initials) for client submissions. Import-from-sample uses the
   existing analyst with a `cv` extraction hint (sample fenced as untrusted).
2. **Rewrite step.** New AI feature `cv_format` through `aiJson` with a zod
   schema matching the template's sections. The CV text enters only via
   `untrusted(...)` with `INJECTION_RULES`. Hard rule in the prompt and a
   post-check: **no new facts** — every employer, title, date, degree and
   number in the output must appear in the source CV; anything unverifiable
   is dropped and flagged, never invented.
3. **Review before export.** The recruiter sees the formatted CV side by side
   with the original, edits any section, then exports. Edits are recorded
   with `captureFeedback` (a person judging AI work), behind the org's
   training consent and naming the candidate so erasure cascades.
4. **Export.** PDF and Word from the edited sections, branded from the
   template. Stored as a new file linked to the candidate + CV version (so
   erasure removes it); not a new CV version (it is a derived document).
5. **Where it lives.** Candidate profile and shortlist: "Format CV" →
   template picker (default preselected) → review → download. Bulk: format
   the whole shortlist into one zip.
6. **Agent tool.** `submit_formatted_cv` (drafts only; a person reviews
   and downloads) for the requisition agent, declared skill `cv_format`;
   bump agent version + `bun run agents:lock`, add an eval scenario, and a
   health rule for repeated "unverifiable facts dropped".
7. **Platform, not per client.** Stock CV templates (e.g. Standard,
   Anonymised client submission, One-page summary) are maintained by the
   platform super admin and available to every organisation; an organisation
   can copy one or import its own, and sets its default. Rendering, the
   rewrite and the no-new-facts check are the same code for everyone —
   organisations differ only in template config.
8. **Access.** Organisation templates set up by HR head / owner (as today).
   Formatting and export open to recruiters. New capability
   `matching.cv_format`, included in `full_pipeline` and offered to every
   workflow profile (on by default where `matching.pool` is on), so it
   needs no per-client switch.

## Invariants touched

`requireOrg`/`requireRole` + `orgId` predicates on every query;
`untrusted` + zod via `aiJson`; feature slug in `AI_FEATURES`; vendor-neutral
copy; `writeAudit` on template save/delete/default (already) and on export;
`captureFeedback` for edits; capability sweep. Schema: only if `kind` has a
check constraint or we add a `formatted_cvs` table — then migration 0103 +
`docs/er-diagram.md`.

## Milestones and effort (one developer)

| #   | Deliverable                                                                  | Days |
| --- | ---------------------------------------------------------------------------- | ---- |
| M1  | `cv` kind, config schema, import from sample, template editor preview        | 2    |
| M2  | `cv_format` rewrite + no-new-facts check + tests                             | 2–3  |
| M3  | Review screen, PDF/Word export, storage, audit, erasure                      | 2–3  |
| M4  | Shortlist bulk export, capability in every profile, platform stock templates | 1–2  |
| M5  | Agent tool, version bump, eval, health rule                                  | 1–2  |

About **9–12 working days** to all of it; **M1–M3 (~1 week)** is enough
for any organisation (Manning first) to try it from the candidate page.

## Open questions (Manning as first pilot)

1. Can they share 2–3 CVs already in their format (and the blank template)?
   Their 1,569 CVs suggest a house format — confirm which file is the master.
2. Anonymised for clients, or full contact details?
3. Must-have fields beyond the CV (notice period, CTC, recruiter remarks)?
   These may need a short form, since raw CVs often lack them.
4. Word, PDF, or both? Any client-specific variants (one template per client)?

## Built in M1–M3 (differences from the design above)

- Gated by the existing `matching.pool` capability (the same one the
  candidate pages need) instead of a new `matching.cv_format` — every
  organisation that can see candidates can format CVs, with no switch.
- With no CV template the formatter uses a built-in layout ("Standard");
  platform stock templates remain M4.
- Exports are downloaded, not stored, so nothing new needs erasing; the
  audit row and the consent-gated training feedback name the candidate.
- Source text is `candidates.resume_text`.

## Built in M4–M5

- Platform stock templates are code (`STOCK_CV_TEMPLATES` in `src/lib/cv-format.ts`):
  Standard, Anonymised client submission, One-page summary (3 bullets per role,
  no projects/languages/certifications). Every picker lists the organisation's
  own CV templates first, then these.
- Every format is stored as a draft (`candidate_formatted_cvs`, migration 0104,
  `ON DELETE CASCADE` from candidates). Format CV reopens the newest; exports
  audit and capture feedback against the stored draft, never client text.
- Shortlist page **CVs**: one template for all shortlisted candidates, fresh
  drafts (30 days) reused, the rest formatted one by one with progress,
  zipped as branded PDFs in the browser; audited once.
- Agent: Intake & matching 1.6.0 calls `submit_formatted_cvs` once someone is
  shortlisted (10 per call, repeats while some remain). Listed in
  `SUBMISSION_TOOLS`: it only prepares drafts. Eval scenario and health rule
  `cv_format.facts_dropped` (3+ agent drafts in 7 days with 3+ facts removed).

## Word template layout (2026-12-02, after the Manning sample)

Importing a `.docx` CV sample now reads its layout straight from the document
XML (`src/lib/docx-layout.ts`, no AI): the label/value **profile table**
(rows such as Name, Visa Status, Notice Period; text already in a value cell,
e.g. the supplier contact, is kept as fixed text), the label-cell **shading**,
a heading colour when headings use one, and the page **header / footer
notices**. These are stored on the CV template (`profileTable`, `tableFill`,
`headerNote`, `footerNote`) and editable in the template editor.

When a CV is formatted, empty rows are filled only from facts the CV states
(name — initials when anonymised — location, languages, skills, current
role, and the new `availability` / `visaStatus` fields, which the
no-new-facts check drops when the CV does not say them); unrecognised rows
stay blank for the recruiter. The PDF and Word exports draw the table with
the shaded label column and print the notices (Word puts them in the real
page header and footer). A section already shown as a table row is not
repeated as its own section.
