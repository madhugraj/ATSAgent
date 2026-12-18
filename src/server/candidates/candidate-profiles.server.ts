/**
 * Side-by-side candidate profiles for the HR copilot ("compare MGCV 1156 and
 * 1350, with skills"): experience, location, recent roles, and skills from the
 * concept index (what the CV shows, resolved through the glossary), strongest
 * first. Organisation-scoped; CV-derived text is returned for an `untrusted`
 * tool result.
 */
import { sql } from "drizzle-orm";

import { db } from "../db";
import { rowsOf } from "../thesaurus/thesaurus.server";
import { escapeLike, plainSearch } from "../../lib/search-text";

export const MAX_PROFILES = 5;
const SKILLS = 15;
const ROLES = 5;

/** "MGCV 1156", "mgcv1156" or "1156" → the forms a candidate name is matched by. */
export function nameForms(ref: string): { exact: string; digits: string | null } {
  const exact = plainSearch(ref);
  const digits = /^\D*(\d{1,7})\s*$/.exec(exact)?.[1] ?? null;
  return { exact, digits };
}

export async function candidateProfiles(orgId: string, refs: string[]) {
  const wanted = refs.slice(0, MAX_PROFILES).map(nameForms);
  const found = rowsOf<{
    id: string;
    full_name: string;
    experience_years: string | null;
    location: string | null;
    cv_language: string | null;
    ref: number;
  }>(
    await db.execute(sql`
      select distinct on (w.i) c.id, c.full_name, c.experience_years, c.location, c.cv_language, w.i as ref
      from unnest(${`{${wanted.map((w) => `"${w.exact.replace(/["\\]/g, "\\$&")}"`).join(",")}}`}::text[],
                  ${`{${wanted.map((w) => `"${w.digits ?? ""}"`).join(",")}}`}::text[])
           with ordinality as w(exact, digits, i)
      join candidates c on c.org_id = ${orgId}::uuid and c.merged_into_id is null
        and (lower(translate(c.full_name, '‘’', '''''')) = lower(w.exact)
          or (w.digits <> '' and c.full_name ~ ('(^|\\D)' || w.digits || '$')))
      order by w.i, (lower(translate(c.full_name, '‘’', '''''')) = lower(w.exact)) desc`),
  );
  // A part of a name ("Ravi", "kumar") finds the one candidate whose name has
  // those words; when several do, none is guessed (it stays not found).
  for (const [k, w] of wanted.entries()) {
    // ref comes back from Postgres as text (ordinality is a bigint).
    if (w.digits || found.some((f) => Number(f.ref) === k + 1)) continue;
    const words = w.exact
      .toLowerCase()
      .split(" ")
      .filter((x) => x.length > 1);
    if (!words.length) continue;
    const hits = rowsOf<(typeof found)[number]>(
      await db.execute(sql`
        select c.id, c.full_name, c.experience_years, c.location, c.cv_language, ${k + 1}::int as ref
        from candidates c
        where c.org_id = ${orgId}::uuid and c.merged_into_id is null
          and ${sql.join(
            words.map(
              (x) =>
                sql`(' ' || lower(translate(c.full_name, '‘’', '''''')) || ' ') like ${`% ${escapeLike(x)} %`}`,
            ),
            sql` and `,
          )}
        limit 2`),
    );
    if (hits.length === 1) found.push(hits[0]!);
  }
  found.sort((a, b) => Number(a.ref) - Number(b.ref));
  const ids = found.map((f) => f.id);
  const skills = ids.length
    ? rowsOf<{ candidate_id: string; label: string; strength: string }>(
        await db.execute(sql`
          select k.candidate_id, c.label, k.strength from candidate_concepts k
          join thesaurus_concepts c on c.id = k.concept_id
          where k.org_id = ${orgId}::uuid and k.candidate_id = any(${`{${ids.join(",")}}`}::uuid[])
            and c.kind not in ('language', 'organisation')
          order by k.candidate_id,
            case k.strength when 'demonstrated' then 0 when 'listed' then 1 else 2 end,
            case k.source when 'claim' then 0 when 'ai' then 1 when 'meaning' then 2 else 3 end`),
      )
    : [];
  const roles = ids.length
    ? rowsOf<{ candidate_id: string; role: string }>(
        await db.execute(sql`
          select cl.candidate_id, cl.raw_value as role from candidate_claims cl
          join lateral (
            select v.id from candidate_cv_versions v
            where v.org_id = cl.org_id and v.candidate_id = cl.candidate_id and v.accepted
            order by v.created_at desc limit 1) v on v.id = cl.version_id
          where cl.org_id = ${orgId}::uuid and cl.claim_type = 'role'
            and cl.candidate_id = any(${`{${ids.join(",")}}`}::uuid[])
          order by cl.candidate_id, cl.created_at`),
      )
    : [];
  const langs = ids.length
    ? rowsOf<{ candidate_id: string; label: string }>(
        await db.execute(sql`
          select distinct k.candidate_id, c.label from candidate_concepts k
          join thesaurus_concepts c on c.id = k.concept_id and c.kind = 'language'
          where k.org_id = ${orgId}::uuid and k.candidate_id = any(${`{${ids.join(",")}}`}::uuid[])`),
      )
    : [];
  const by = <T extends { candidate_id: string }>(rows: T[], id: string) =>
    rows.filter((r) => r.candidate_id === id);
  return {
    profiles: found.map((f) => ({
      name: f.full_name,
      page: `/candidates/${f.id}`,
      experienceYears: f.experience_years === null ? null : Number(f.experience_years),
      location: f.location,
      cvLanguage: f.cv_language,
      spokenLanguages: by(langs, f.id).map((l) => l.label),
      roles: by(roles, f.id)
        .slice(0, ROLES)
        .map((r) => r.role.slice(0, 120)),
      skills: by(skills, f.id)
        .slice(0, SKILLS)
        .map((s) => (s.strength === "demonstrated" ? s.label : `${s.label} (listed)`)),
    })),
    notFound: wanted
      .filter((_, i) => !found.some((f) => Number(f.ref) === i + 1))
      .map((w) => w.exact),
  };
}
