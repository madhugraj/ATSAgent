/**
 * Personal data at rest (DPDP Act s.8(5) safeguards): stored files and the
 * sensitive onboarding columns are encrypted, read back plain through the app,
 * refuse to open under another path or a tampered value, legacy plaintext
 * still reads, and erasing a candidate removes every pre-onboarding file.
 *
 * Run: DATABASE_URL=postgres://…/atsagent_test bun --env-file=.env.local test scripts/data-at-rest.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";

const storageDir = mkdtempSync(path.join(tmpdir(), "atsiq-at-rest-"));
process.env["LOCAL_STORAGE_DIR"] = storageDir;
process.env.SECRET_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

const { db } = await import("../src/server/db");
const {
  applications,
  candidates,
  onboardingDeclarations,
  onboardingDocuments,
  organizations,
  requisitions,
} = await import("../drizzle/schema");
const crypto = await import("../src/server/crypto");
const { encryptStoredObject, getObject, listAllKeys, putObject } =
  await import("../src/server/storage");
const { eraseCandidatesCore } = await import("../src/server/erase.server");

const stamp = Date.now();
const ID_NUMBER = "ABCPK1234Z";
let orgId: string;
let candidateId: string;
let appId: string;

beforeAll(async () => {
  [{ id: orgId }] = (await db
    .insert(organizations)
    .values({ name: `rest-${stamp}`, slug: `rest-${stamp}`, status: "active", hqCountry: "India" })
    .returning({ id: organizations.id })) as [{ id: string }];
  const [r] = await db
    .insert(requisitions)
    .values({ orgId, code: `REQ-REST-${stamp}`, title: "Analyst", status: "approved" } as never)
    .returning({ id: requisitions.id });
  [{ id: candidateId }] = (await db
    .insert(candidates)
    .values({ orgId, fullName: "Ravi Kumar", email: `ravi-${stamp}@cand.local` })
    .returning({ id: candidates.id })) as [{ id: string }];
  [{ id: appId }] = (await db
    .insert(applications)
    .values({ orgId, requisitionId: r!.id, candidateId, stage: "offer" } as never)
    .returning({ id: applications.id })) as [{ id: string }];
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("file encryption", () => {
  test("a stored file is ciphertext on disk and plain through getObject", async () => {
    const key = `${orgId}/onboarding/${candidateId}/1-pan.pdf`;
    const plain = new TextEncoder().encode(`PAN card ${ID_NUMBER} Ravi Kumar`);
    await putObject(key, plain, "application/pdf");
    const onDisk = readFileSync(path.join(storageDir, key));
    expect(crypto.isEncryptedObject(onDisk)).toBe(true);
    expect(onDisk.toString("latin1")).not.toContain(ID_NUMBER);
    const got = await getObject(key);
    expect(new TextDecoder().decode(got!.bytes)).toBe(`PAN card ${ID_NUMBER} Ravi Kumar`);
  });

  test("a file moved to another path will not open; legacy plaintext passes through", () => {
    const sealed = crypto.encryptObject(new TextEncoder().encode("x"), "org/a/file");
    expect(() => crypto.decryptObject(sealed, "org/b/file")).toThrow();
    const legacy = new TextEncoder().encode("%PDF-1.4 old file");
    expect(crypto.decryptObject(legacy, "any")).toEqual(legacy);
  });
});

describe("backfill", () => {
  test("a file stored before encryption is re-written encrypted, once", async () => {
    const key = `${orgId}/legacy/old-cv.pdf`;
    mkdirSync(path.join(storageDir, orgId, "legacy"), { recursive: true });
    writeFileSync(path.join(storageDir, key), "old CV Ravi Kumar");
    writeFileSync(path.join(storageDir, `${key}.ct`), "application/pdf");
    expect(await listAllKeys()).toContain(key);
    expect(await encryptStoredObject(key)).toBe(true);
    expect(crypto.isEncryptedObject(readFileSync(path.join(storageDir, key)))).toBe(true);
    expect(await encryptStoredObject(key)).toBe(false);
    expect(new TextDecoder().decode((await getObject(key))!.bytes)).toBe("old CV Ravi Kumar");
  });
});

describe("field encryption", () => {
  test("document readings and declarations are ciphertext in the database", async () => {
    const [doc] = await db
      .insert(onboardingDocuments)
      .values({
        orgId,
        applicationId: appId,
        candidateId,
        docType: "id_proof",
        fileName: "pan.pdf",
        extractedText: `Permanent Account Number ${ID_NUMBER}`,
        extracted: { id_number: ID_NUMBER, name: "Ravi Kumar" },
        declared: { idName: "Ravi Kumar", idNumberLast4: "234Z" },
      } as never)
      .returning({ id: onboardingDocuments.id });
    await db.insert(onboardingDeclarations).values({
      orgId,
      applicationId: appId,
      candidateId,
      pay: { currentCtc: 1_250_000 },
      experience: [{ employer: "Acme" }],
      education: { degree: "B.Com" },
    } as never);

    const raw = await db.execute<Record<string, unknown>>(
      sql`select extracted_text, extracted::text as extracted, declared::text as declared
          from onboarding_documents where id = ${doc!.id}`,
    );
    const rawDecl = await db.execute<Record<string, unknown>>(
      sql`select pay::text as pay, experience::text as experience, education::text as education
          from onboarding_declarations where application_id = ${appId}`,
    );
    const dump = JSON.stringify([...raw, ...rawDecl]);
    expect(dump).not.toContain(ID_NUMBER);
    expect(dump).not.toContain("1250000");
    expect(dump).not.toContain("Acme");
    expect(dump).toContain("enc:f1.");

    const [back] = await db
      .select()
      .from(onboardingDocuments)
      .where(eq(onboardingDocuments.id, doc!.id));
    expect(back!.extractedText).toBe(`Permanent Account Number ${ID_NUMBER}`);
    expect(back!.extracted).toEqual({ id_number: ID_NUMBER, name: "Ravi Kumar" });
    const [decl] = await db
      .select()
      .from(onboardingDeclarations)
      .where(eq(onboardingDeclarations.applicationId, appId));
    expect(decl!.pay).toEqual({ currentCtc: 1_250_000 });
    expect(decl!.experience).toEqual([{ employer: "Acme" }]);
  });

  test("rows written before encryption still read", async () => {
    const [doc] = await db
      .insert(onboardingDocuments)
      .values({
        orgId,
        applicationId: appId,
        candidateId,
        docType: "payslip",
        fileName: "old.pdf",
      } as never)
      .returning({ id: onboardingDocuments.id });
    await db.execute(
      sql`update onboarding_documents set extracted = '{"gross": 90000}'::jsonb,
          extracted_text = 'old payslip' where id = ${doc!.id}`,
    );
    const [back] = await db
      .select()
      .from(onboardingDocuments)
      .where(eq(onboardingDocuments.id, doc!.id));
    expect(back!.extracted).toEqual({ gross: 90000 });
    expect(back!.extractedText).toBe("old payslip");
  });

  test("a tampered value reads as nothing, never as partial plaintext", () => {
    const sealed = crypto.encryptField("secret");
    const bad = `${sealed.slice(0, -4)}AAAA`;
    expect(crypto.decryptField(bad)).toBeNull();
    expect(crypto.decryptField(sealed)).toBe("secret");
  });
});

describe("erasure", () => {
  test("erasing a candidate deletes every pre-onboarding file in their folder", async () => {
    const filed = `${orgId}/onboarding/${candidateId}/2-photo.jpg`;
    const stray = `${orgId}/onboarding/${candidateId}/3-left-over.pdf`;
    await putObject(filed, new Uint8Array([1, 2, 3]), "image/jpeg");
    await putObject(stray, new Uint8Array([4, 5, 6]), "application/pdf");
    await db.insert(onboardingDocuments).values({
      orgId,
      applicationId: appId,
      candidateId,
      docType: "photo",
      fileName: "photo.jpg",
      filePath: filed,
    } as never);

    const erased = await eraseCandidatesCore(orgId, [candidateId]);
    expect(erased.map((e) => e.id)).toEqual([candidateId]);
    expect(await getObject(filed)).toBeNull();
    expect(await getObject(stray)).toBeNull();
    expect(await getObject(`${orgId}/onboarding/${candidateId}/1-pan.pdf`)).toBeNull();
    const left = await db
      .select({ id: onboardingDocuments.id })
      .from(onboardingDocuments)
      .where(eq(onboardingDocuments.candidateId, candidateId));
    expect(left).toHaveLength(0);
  });
});
