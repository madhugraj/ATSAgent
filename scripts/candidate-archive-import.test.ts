/**
 * Archive import (plan rows 3–4, A3): staging rejects unsupported/duplicate
 * files; a trial run reads files without creating candidates and leaves no
 * staged bytes; a real import creates candidates with CV versions through the
 * intake core; re-running skips files the organisation already holds; an
 * organisation at its AI spend cap is deferred without burning attempts.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/candidate-archive-import.test.ts
 */
import { readFileSync } from "node:fs";
try {
  const dotEnv = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of dotEnv.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !m[1]!.startsWith("DATABASE_URL") && process.env[m[1]!] === undefined)
      process.env[m[1]!] = m[2]!;
  }
} catch {
  // no .env.local — the caller must have exported everything.
}
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");
delete process.env["PARSER_URL"];
delete process.env["S3_BUCKET"];

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { and, eq } from "drizzle-orm";

// Deterministic "AI": the resume parser reads the name and email lines.
let failParses = 0; // the next N CV reads fail (a provider timeout)
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiJson: async (opts: {
    prompt: string;
    feature: string;
    schema?: { parse: (v: unknown) => unknown };
  }) => {
    if (opts.feature === "resume_parse" && failParses > 0) {
      failParses--;
      return { ok: false, error: "AI request failed: The operation was aborted due to timeout" };
    }
    const name = opts.prompt.match(/Name: ([^\n<]+)/)?.[1]?.trim() ?? null;
    const email = opts.prompt.match(/Email: ([^\s<]+)/)?.[1]?.trim() ?? null;
    const raw =
      opts.feature === "resume_parse"
        ? { full_name: name, email, skills: ["Sales"], employment_history: [] }
        : { claims: [] };
    return { ok: true, data: opts.schema ? opts.schema.parse(raw) : raw };
  },
}));
let capOn = false;
const realCap = await import("../src/server/ai-spend-cap");
mock.module("../src/server/ai-spend-cap", () => ({
  ...realCap,
  spendCapRefusal: async () => (capOn ? "cap reached" : null),
}));

const { db } = await import("../src/server/db");
const {
  auditLog,
  candidateArchiveImports,
  candidateArchiveItems,
  candidateCvVersions,
  candidateIdentityKeys,
  candidates,
  organizations,
} = await import("../drizzle/schema");
const archive = await import("../src/server/candidates/archive-import.server");
const { getObject } = await import("../src/server/storage");

const stamp = Date.now();
let orgA: string;

const cv = (n: number) =>
  new TextEncoder().encode(
    `Name: Person ${n} Archive\nEmail: person${n}-${stamp}@example.test\n` +
      "Account manager with ten years of marketplace seller growth experience across Europe. ".repeat(
        2,
      ),
  );

async function mkImport(trialRun: boolean, trialLimit?: number) {
  return (
    await db
      .insert(candidateArchiveImports)
      .values({ orgId: orgA, name: `t-${trialRun}`, trialRun, trialLimit: trialLimit ?? null })
      .returning()
  )[0]!;
}

async function run(importId: string) {
  await db
    .update(candidateArchiveImports)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(candidateArchiveImports.id, importId));
  for (let i = 0; i < 10; i++) {
    const c = await archive.drainArchiveImports({ limit: 25 });
    if (!c["claimed"]) break;
  }
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  orgA = (
    await db
      .insert(organizations)
      .values({ name: "Archive A", slug: `archive-a-${stamp}`, status: "active" })
      .returning({ id: organizations.id })
  )[0]!.id;
});

afterAll(async () => {
  if (orgA) {
    await db.delete(auditLog).where(eq(auditLog.orgId, orgA));
    await db.delete(organizations).where(eq(organizations.id, orgA));
  }
});

describe("staging", () => {
  test("rejects unsupported types and de-duplicates identical files", async () => {
    const imp = await mkImport(false);
    const a = await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "x.exe",
      bytes: cv(0),
    });
    expect(a.status).toBe("rejected");
    const b = await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "a.txt",
      bytes: cv(0),
    });
    const c = await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "copy.txt",
      bytes: cv(0),
    });
    expect(b.status).toBe("staged");
    expect(c.status).toBe("duplicate");
    await archive.finaliseImport(orgA, imp.id, "cancelled");
    const items = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id));
    expect(items.every((i) => i.stagedPath === null)).toBe(true);
  });
});

describe("trial and real import", () => {
  test("a trial reads up to its limit, writes no candidates and keeps no staged bytes", async () => {
    const imp = await mkImport(true, 10);
    const paths: string[] = [];
    for (let n = 1; n <= 12; n++)
      await archive.stageArchiveFile({
        orgId: orgA,
        importId: imp.id,
        fileName: `cv${n}.txt`,
        bytes: cv(n),
      });
    for (const i of await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id)))
      paths.push(i.stagedPath!);
    await run(imp.id);
    const people = await db.select().from(candidates).where(eq(candidates.orgId, orgA));
    expect(people).toHaveLength(0);
    const [view] = (await archive.listArchiveImports(orgA)).filter((v) => v.id === imp.id);
    expect(view!.status).toBe("done");
    expect(view!.report!.readable).toBe(10);
    expect(view!.report!.withEmail).toBe(10);
    for (const p of paths) expect(await getObject(p)).toBeNull();
  });

  test("a real import creates candidates with versions; re-running skips held files", async () => {
    const imp = await mkImport(false);
    for (let n = 20; n < 25; n++)
      await archive.stageArchiveFile({
        orgId: orgA,
        importId: imp.id,
        fileName: `cv${n}.txt`,
        bytes: cv(n),
      });
    await run(imp.id);
    const people = await db.select().from(candidates).where(eq(candidates.orgId, orgA));
    expect(people).toHaveLength(5);
    const versions = await db
      .select()
      .from(candidateCvVersions)
      .where(eq(candidateCvVersions.orgId, orgA));
    expect(versions).toHaveLength(5);
    expect(versions.every((v) => v.source === "archive_import")).toBe(true);

    const again = await mkImport(false);
    for (let n = 20; n < 25; n++)
      await archive.stageArchiveFile({
        orgId: orgA,
        importId: again.id,
        fileName: `cv${n}.txt`,
        bytes: cv(n),
      });
    await run(again.id);
    const items = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, again.id));
    expect(items.every((i) => i.status === "skipped" && i.candidateId)).toBe(true);
    expect(await db.select().from(candidates).where(eq(candidates.orgId, orgA))).toHaveLength(5);
  });

  test("a retry after an interrupted attempt counts as imported; a different CV of the same person is merged", async () => {
    const first = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: first.id,
      fileName: "cv40.txt",
      bytes: cv(40),
    });
    await run(first.id);
    const [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, first.id));
    // Interrupted before the file fingerprint was saved: the held-file check misses.
    await db
      .delete(candidateIdentityKeys)
      .where(
        and(
          eq(candidateIdentityKeys.candidateId, item!.candidateId!),
          eq(candidateIdentityKeys.keyType, "file_hash"),
        ),
      );
    const retry = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: retry.id,
      fileName: "cv40.txt",
      bytes: cv(40),
    });
    await run(retry.id);
    const [again] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, retry.id));
    expect(again!.candidateId).toBe(item!.candidateId);
    expect(again!.status).toBe("done");

    // Same person (same email), a different CV: a real merge.
    const other = await mkImport(false);
    const updated = new TextEncoder().encode(
      new TextDecoder().decode(cv(40)) + " Now also leads a team of six account managers.",
    );
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: other.id,
      fileName: "cv40-2025.txt",
      bytes: updated,
    });
    await run(other.id);
    const [merged] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, other.id));
    expect(merged!.candidateId).toBe(item!.candidateId);
    expect(merged!.status).toBe("merged");
  });

  test("a failed CV read is retried, never saved as a placeholder candidate", async () => {
    const imp = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "cv60.txt",
      bytes: cv(60),
    });
    await db
      .update(candidateArchiveImports)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(candidateArchiveImports.id, imp.id));
    failParses = 2;
    await archive.drainArchiveImports({ limit: 5 });
    let [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id));
    expect(item!.status).toBe("pending");
    expect(item!.candidateId).toBeNull();
    await run(imp.id);
    [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id));
    expect(item!.status).toBe("done");
    const [person] = await db
      .select()
      .from(candidates)
      .where(eq(candidates.id, item!.candidateId!));
    expect(person!.fullName).toBe("Person 60 Archive");
    expect(person!.skills).toContain("Sales");
  });

  test("at the spend cap items are deferred without burning attempts", async () => {
    const imp = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "cap.txt",
      bytes: cv(99),
    });
    await db
      .update(candidateArchiveImports)
      .set({ status: "running" })
      .where(eq(candidateArchiveImports.id, imp.id));
    capOn = true;
    const c = await archive.drainArchiveImports({ limit: 5 });
    capOn = false;
    expect(c["deferred"]).toBe(1);
    const [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(and(eq(candidateArchiveItems.importId, imp.id)));
    expect(item!.status).toBe("pending");
    expect(item!.attempts).toBe(0);
    await archive.finaliseImport(orgA, imp.id, "cancelled");
  });
});

describe("a late attempt after its lease ran out (TC-57)", () => {
  test("a finished item keeps its result when the slower attempt reports the file gone", async () => {
    const imp = await mkImport(false);
    const staged = await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "late.txt",
      bytes: cv(57),
    });
    expect(staged.status).toBe("staged");
    const [before] = await db
      .select()
      .from(candidateArchiveItems)
      .where(
        and(
          eq(candidateArchiveItems.importId, imp.id),
          eq(candidateArchiveItems.fileName, "late.txt"),
        ),
      );
    // The second attempt finishes first and imports the CV.
    await run(imp.id);
    const [done] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.id, before!.id));
    expect(done!.status).toBe("done");
    // The first attempt wakes up holding the old staged path, now deleted.
    await archive.finishItem({ id: before!.id, staged_path: before!.stagedPath }, "failed", {
      detail: archive.ARCHIVE_REASON.missing,
    });
    const [after] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.id, before!.id));
    expect(after!.status).toBe("done");
    expect(after!.candidateId).toBe(done!.candidateId);
    expect(after!.detail).toBe(done!.detail);
  });
});

describe("unreadable files (TC-58)", () => {
  test("an empty or tiny file is refused at staging with a plain reason", async () => {
    const imp = await mkImport(true, 10);
    const staged = await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "qa-auto-notzip.txt",
      bytes: new TextEncoder().encode("hello"),
    });
    expect(staged.status).toBe("rejected");
    expect(staged.reason).toBe(archive.ARCHIVE_REASON.tooSmall);
    await archive.finaliseImport(orgA, imp.id, "cancelled");
  });

  test("a staged text file with too little text fails on the first pass and the import completes", async () => {
    const { putObject } = await import("../src/server/storage");
    const imp = await mkImport(true, 10);
    const bytes = new TextEncoder().encode(" ".repeat(100) + "hello");
    const path = `${archive.stagedPrefix(orgA, imp.id)}short.txt`;
    await putObject(path, bytes, "text/plain");
    await db.insert(candidateArchiveItems).values({
      orgId: orgA,
      importId: imp.id,
      fileName: "short.txt",
      fileHash: `short-${stamp}`,
      fileSize: bytes.byteLength,
      stagedPath: path,
    });
    await db
      .update(candidateArchiveImports)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(candidateArchiveImports.id, imp.id));
    // Even at the spend cap: an unreadable file needs no AI read, so it never waits.
    capOn = true;
    await archive.drainArchiveImports({ limit: 5 });
    capOn = false;
    const [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id));
    expect(item!.status).toBe("failed");
    expect(item!.attempts).toBe(1);
    expect(item!.detail).toBe(archive.ARCHIVE_REASON.unreadable);
    expect(await getObject(path)).toBeNull();
    const [view] = (await archive.listArchiveImports(orgA)).filter((v) => v.id === imp.id);
    expect(view!.status).toBe("done");
  });
});

describe("removing a finished import (TC-65)", () => {
  test("removing an import that brought candidates in keeps the candidates", async () => {
    const imp = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: imp.id,
      fileName: "cv70.txt",
      bytes: cv(70),
    });
    await run(imp.id);
    const [item] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, imp.id));
    expect(item!.candidateId).toBeTruthy();
    expect(await archive.importCandidateCount(orgA, imp.id)).toBe(1);
    // A second import of the same file only finds the person already held: it
    // brought nobody in, so it counts zero.
    const again = await mkImport(false);
    await archive.stageArchiveFile({
      orgId: orgA,
      importId: again.id,
      fileName: "cv70-again.txt",
      bytes: cv(70),
    });
    await run(again.id);
    const [dup] = await db
      .select()
      .from(candidateArchiveItems)
      .where(eq(candidateArchiveItems.importId, again.id));
    expect(dup!.status).toBe("skipped");
    expect(await archive.importCandidateCount(orgA, again.id)).toBe(0);
    // Another organisation's id never matches.
    await archive.removeArchiveImport(crypto.randomUUID(), imp.id);
    expect(
      await db.select().from(candidateArchiveImports).where(eq(candidateArchiveImports.id, imp.id)),
    ).toHaveLength(1);
    await archive.removeArchiveImport(orgA, imp.id);
    expect(
      await db.select().from(candidateArchiveImports).where(eq(candidateArchiveImports.id, imp.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(candidateArchiveItems)
        .where(eq(candidateArchiveItems.importId, imp.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(candidates).where(eq(candidates.id, item!.candidateId!)),
    ).toHaveLength(1);
  });
});
