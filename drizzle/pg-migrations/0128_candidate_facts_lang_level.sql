-- Spoken-language level as a CV fact (src/lib/language-level.ts):
--   lang_level key = language concept id, value = CEFR level 1 (A1) … 6 (C2 / native)
-- Matching checks it against the level a requirement asks ("German C1").
-- A CV that names a language without a level stores no row (not stated ≠ low).
alter table candidate_facts drop constraint if exists candidate_facts_kind_check;
alter table candidate_facts add constraint candidate_facts_kind_check
  check (kind in ('years', 'degree', 'shift', 'lang_level'));
