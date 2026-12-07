/**
 * Seed the platform starter packs (src/lib/thesaurus-packs.ts) now, instead of
 * waiting for the next thesaurus sweep. Idempotent.
 *
 *   bun --env-file=.env.local scripts/thesaurus-packs.ts
 *
 * Existing CVs pick the new concepts up on the next concept-index rebuild.
 */
import { seedPlatformPacks } from "../src/server/thesaurus/packs.server";

console.log(JSON.stringify(await seedPlatformPacks()));
process.exit(0);
