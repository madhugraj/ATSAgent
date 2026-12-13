/**
 * One-off backfill (DPDP Act safeguards): re-write every stored file and every
 * sensitive onboarding column that was saved before encryption at rest.
 * Idempotent — encrypted data is skipped. Needs SECRET_ENCRYPTION_KEY.
 *
 * Run: bun --env-file=.env.local scripts/encrypt-at-rest.ts [--dry-run]
 */
import { sql } from "drizzle-orm";

const dry = process.argv.includes("--dry-run");
const { encryptionEnabled } = await import("../src/server/crypto");
if (!encryptionEnabled()) {
  console.error("SECRET_ENCRYPTION_KEY is not set — nothing to encrypt with.");
  process.exit(1);
}
const { db } = await import("../src/server/db");
const { onboardingDeclarations, onboardingDocuments } = await import("../drizzle/schema");
const { encryptStoredObject, listAllKeys } = await import("../src/server/storage");

let files = 0;
const keys = await listAllKeys();
for (const key of keys) {
  if (dry) continue;
  if (await encryptStoredObject(key)) files++;
}
console.log(`files: ${keys.length} stored, ${dry ? "dry run" : `${files} encrypted now`}`);

// Plain rows: a column that is not already an "enc:f1." value. Reading through
// drizzle gives the plain value; writing it back through drizzle encrypts it.
const plainDocs = await db.execute<{ id: string }>(sql`
  select id from onboarding_documents
  where (extracted_text is not null and extracted_text not like 'enc:f1.%')
     or (extracted is not null and jsonb_typeof(extracted) <> 'string')
     or (declared is not null and jsonb_typeof(declared) <> 'string')`);
const plainDecls = await db.execute<{ id: string }>(sql`
  select id from onboarding_declarations
  where (pay is not null and jsonb_typeof(pay) <> 'string')
     or (experience is not null and jsonb_typeof(experience) <> 'string')
     or (education is not null and jsonb_typeof(education) <> 'string')`);
console.log(`rows: ${plainDocs.length} documents, ${plainDecls.length} declarations to encrypt`);
if (!dry) {
  const { eq } = await import("drizzle-orm");
  for (const { id } of plainDocs) {
    const [r] = await db.select().from(onboardingDocuments).where(eq(onboardingDocuments.id, id));
    if (!r) continue;
    await db
      .update(onboardingDocuments)
      .set({ extractedText: r.extractedText, extracted: r.extracted, declared: r.declared })
      .where(eq(onboardingDocuments.id, id));
  }
  for (const { id } of plainDecls) {
    const [r] = await db
      .select()
      .from(onboardingDeclarations)
      .where(eq(onboardingDeclarations.id, id));
    if (!r) continue;
    await db
      .update(onboardingDeclarations)
      .set({ pay: r.pay, experience: r.experience, education: r.education })
      .where(eq(onboardingDeclarations.id, id));
  }
  console.log("rows encrypted");
}
process.exit(0);
