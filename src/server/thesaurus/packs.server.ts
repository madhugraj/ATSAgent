/**
 * Seed the platform starter packs (src/lib/thesaurus-packs.ts) into the
 * platform layer: concepts and labels with org_id null, source 'platform',
 * trust 'approved'. Idempotent; a label already blocked at platform level
 * stays blocked. Runs once per process from the thesaurus sweep and from
 * `bun scripts/thesaurus-packs.ts`.
 */
import { sql } from "drizzle-orm";

import { normTerm } from "@/lib/term-norm";
import { PACKS, PACKS_VERSION, type Pack } from "@/lib/thesaurus-packs";
import { db } from "../db";
import { log } from "../log";
import { rowsOf } from "./thesaurus.server";

const NIL = "00000000-0000-0000-0000-000000000000";

let seeded = 0;

/** Platform concepts and labels for every pack; returns the labels newly added. */
export async function seedPlatformPacks(
  packs: Pack[] = PACKS,
): Promise<{ concepts: number; added: number }> {
  let concepts = 0;
  let added = 0;
  for (const p of packs)
    for (const c of p.concepts) {
      const kind = c.kind ?? "skill";
      const [row] = rowsOf<{ id: string }>(
        await db.execute(sql`
          insert into thesaurus_concepts (org_id, label, kind, sector)
          values (null, ${c.label}, ${kind}, ${p.sector})
          on conflict (coalesce(org_id, ${NIL}::uuid), coalesce(client_id, ${NIL}::uuid), lower(label))
          do update set sector = coalesce(thesaurus_concepts.sector, excluded.sector)
          returning id`),
      );
      concepts++;
      const labels = [
        { text: c.label, type: "preferred", cs: false },
        ...(c.syn ?? []).map((s) => ({ text: s, type: "synonym", cs: false })),
        ...(c.abbr ?? []).map((a) => ({ text: a, type: "abbreviation", cs: true })),
      ];
      for (const l of labels) {
        const res = await db.execute(sql`
          insert into thesaurus_labels
            (concept_id, org_id, text, text_norm, lang, type, case_sensitive, trust, source, evidence)
          values (${row!.id}::uuid, null, ${l.text}, ${normTerm(l.text)}, 'en', ${l.type}, ${l.cs},
            'approved', 'platform', 0)
          on conflict (coalesce(org_id, ${NIL}::uuid), coalesce(client_id, ${NIL}::uuid),
            concept_id, lang, text_norm, case_sensitive)
          do nothing
          returning id`);
        added += rowsOf(res).length;
      }
    }
  return { concepts, added };
}

/**
 * Seed once per process (per PACKS_VERSION). Returns true when labels were
 * added, so the caller refreshes every organisation's meaning links.
 */
export async function ensurePlatformPacks(): Promise<boolean> {
  if (seeded === PACKS_VERSION) return false;
  try {
    const r = await seedPlatformPacks();
    seeded = PACKS_VERSION;
    if (r.added) log.info("thesaurus.packs_seeded", { version: PACKS_VERSION, added: r.added });
    return r.added > 0;
  } catch (e) {
    log.warn("thesaurus.packs_failed", { error: e as Error });
    return false;
  }
}
