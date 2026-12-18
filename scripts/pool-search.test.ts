/**
 * Talent pool search (Phase 3): "Java AND Spring" against known candidates,
 * read by thesaurus and meaning only — never by pattern. With the embedding
 * service down the person is told meaning search is unavailable, and the
 * exact terms and thesaurus still answer. Every phrase of a long boolean
 * query is read (no 12-phrase cap), and results come with a relevance.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/pool-search.test.ts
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

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";

// The embedding service is down: meaning search cannot run.
let embedCalls = 0;
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiEmbed: async () => {
    embedCalls++;
    return { ok: false, message: "embedding unavailable (test)" };
  },
}));

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { normTerm } = await import("../src/lib/term-norm");
const { poolSearch } = await import("../src/server/thesaurus/pool-search.server");

const stamp = Date.now();
let orgId = "";
const ids: Record<string, string> = {};

/** A candidate whose CV reader found these terms; `concept` links them to a thesaurus concept. */
async function person(name: string, terms: string[], concept?: { id: string; term: string }) {
  const [c] = await db
    .insert(S.candidates)
    .values({ orgId, fullName: name, email: `${name.toLowerCase()}-${stamp}@x.test` })
    .returning();
  const [v] = await db
    .insert(S.candidateCvVersions)
    .values({
      orgId,
      candidateId: c!.id,
      source: "upload",
      parsedText: "x",
      extractionStatus: "done",
    })
    .returning();
  for (const term of [...terms, ...(concept ? [concept.term] : [])]) {
    const [claim] = await db
      .insert(S.candidateClaims)
      .values({
        orgId,
        candidateId: c!.id,
        versionId: v!.id,
        claimType: "skill",
        rawValue: term,
        normalisedValue: term.toLowerCase(),
        evidenceStrength: "demonstrated",
        passage: `Built services with ${term}.`,
      })
      .returning();
    if (terms.includes(term))
      await db.insert(S.candidateTerms).values({
        orgId,
        candidateId: c!.id,
        versionId: v!.id,
        claimId: claim!.id,
        term,
        termNorm: normTerm(term),
        strength: "demonstrated",
        source: "claim",
      });
    else
      await db.insert(S.candidateConcepts).values({
        orgId,
        candidateId: c!.id,
        versionId: v!.id,
        claimId: claim!.id,
        conceptId: concept!.id,
        term,
        strength: "demonstrated",
        source: "claim",
      });
  }
  ids[name] = c!.id;
}

const names = (set: Iterable<string>) =>
  [...set].map((id) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id).sort();

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  orgId = (
    await db
      .insert(S.organizations)
      .values({ name: "Search A", slug: `search-a-${stamp}`, status: "active" })
      .returning()
  )[0]!.id;
  // The organisation's thesaurus says "Spring" names the Spring Framework concept;
  // Dan's CV reached that concept through "Spring Boot".
  const [spring] = await db
    .insert(S.thesaurusConcepts)
    .values({ orgId, label: "Spring Framework", kind: "skill" })
    .returning();
  await db.insert(S.thesaurusLabels).values({
    conceptId: spring!.id,
    orgId,
    text: "Spring",
    textNorm: normTerm("Spring"),
    trust: "approved",
    source: "person",
  });
  await person("Alice", ["Java", "Spring"]);
  await person("Bob", ["Java"]);
  await person("Carol", ["Spring"]);
  await person("Dan", ["Java"], { id: spring!.id, term: "Spring Boot" });
  // "JavaScript" must never answer "Java": the search reads terms, not substrings.
  await person("Erin", ["JavaScript", "Spring"]);
});

afterAll(async () => {
  if (orgId) await db.delete(S.organizations).where(eq(S.organizations.id, orgId));
});

describe('"Java AND Spring" against known candidates', () => {
  test("finds exactly the people whose CVs hold both, the thesaurus included", async () => {
    const out = await poolSearch(orgId, "Java AND Spring");
    expect(out?.mode).toBe("boolean");
    expect(names(out!.ids)).toEqual(["Alice", "Dan"]);
    expect(out!.phrases).toBe(2);
  });

  test("the embedding outage is reported, not silent", async () => {
    embedCalls = 0;
    const out = await poolSearch(orgId, "Java AND Spring");
    expect(out!.notices).toEqual(["meaning_unavailable"]);
    expect(embedCalls).toBeGreaterThan(0);
  });

  test("a failed CV lookup says a boolean search matched no one, not that names were matched", async () => {
    // A malformed organisation id makes every lookup fail.
    const bool = await poolSearch("not-a-uuid", "Java AND Spring");
    expect(bool!.ids.size).toBe(0);
    expect(bool!.notices).toContain("boolean_search_failed");
    expect(bool!.notices).not.toContain("search_failed");
    const single = await poolSearch("not-a-uuid", "Spring");
    expect(single!.notices).toContain("search_failed");
    expect(single!.notices).not.toContain("boolean_search_failed");
  });

  test("OR and NOT combine the same sets", async () => {
    const or = await poolSearch(orgId, "Java OR Spring");
    expect(names(or!.ids)).toEqual(["Alice", "Bob", "Carol", "Dan", "Erin"]);
    // Answering both phrases ranks above answering one.
    expect(or!.relevance.get(ids["Alice"]!)!).toBeGreaterThan(or!.relevance.get(ids["Bob"]!)!);
    const not = await poolSearch(orgId, "Spring NOT Java");
    expect(names(not!.ids)).toEqual(["Carol", "Erin"]);
  });

  test("a long query reads every phrase (no 12-phrase cap)", async () => {
    const filler = Array.from({ length: 12 }, (_, i) => `Filler${i}`).join(" OR ");
    const out = await poolSearch(orgId, `${filler} OR Spring`);
    expect(out!.phrases).toBe(13);
    // The 13th phrase still answers.
    expect(names(out!.ids)).toEqual(["Alice", "Carol", "Dan", "Erin"]);
  });

  test("a single phrase is read by thesaurus and meaning, with relevance", async () => {
    const out = await poolSearch(orgId, "Spring");
    expect(out?.mode).toBe("semantic");
    expect(names(out!.ids)).toEqual(["Alice", "Carol", "Dan", "Erin"]);
    for (const id of out!.ids) expect(out!.relevance.get(id)).toBeGreaterThan(0);
  });
});
