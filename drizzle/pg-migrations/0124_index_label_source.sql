-- Concept index: a requirement concept's own label found as a whole word in a
-- CV claim (src/server/candidates/concept-index.server.ts rebuildIndex, source
-- 'label'). No AI; makes the index hold every concept words would find for a
-- requirement.
alter table candidate_concepts drop constraint if exists candidate_concepts_source_check;
alter table candidate_concepts add constraint candidate_concepts_source_check
  check (source in ('claim','ai','competency','meaning','label'));
-- A label found in the CV text outside any claim (skills block, headings) has
-- no claim to cite; matching weighs it like a words text-only hit.
alter table candidate_concepts alter column claim_id drop not null;
