/**
 * Field guard: a field the model returned but a lenient schema blanked is
 * named (with its shape) and recorded; a CV parse that leaves education empty
 * while the CV names a degree is recorded as missing. Provider HTTP is stubbed.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { aiFieldIssues, aiSettings, organizations } from "../drizzle/schema";
import { droppedFields } from "../src/lib/ai-field-guard";
import { aiJson, writeProviderKey } from "../src/lib/ai-gateway.server";
import { parseCv } from "../src/lib/intake.server";
import { db } from "../src/server/db";

const stamp = Date.now();
let orgId = "";
const realFetch = globalThis.fetch;

/** Gemini streams one JSON answer. */
function answer(json: unknown) {
  globalThis.fetch = (async () =>
    new Response(
      `data: ${JSON.stringify({
        candidates: [
          { content: { parts: [{ text: JSON.stringify(json) }] }, finishReason: "STOP" },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 },
      })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )) as never;
}

const issues = () =>
  db
    .select({ field: aiFieldIssues.field, kind: aiFieldIssues.kind, shape: aiFieldIssues.shape })
    .from(aiFieldIssues)
    .where(eq(aiFieldIssues.orgId, orgId));

beforeAll(async () => {
  const [o] = await db
    .insert(organizations)
    .values({ name: "Guard Org", slug: `guard-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  await db
    .insert(aiSettings)
    .values({ orgId, singleton: true, provider: "google", model: "gemini-x" });
  await writeProviderKey(orgId, "google", "k");
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await db.delete(aiFieldIssues).where(eq(aiFieldIssues.orgId, orgId));
});
afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

test("droppedFields names returned-but-blanked fields, nested one level", () => {
  expect(
    droppedFields(
      {
        education: [{ degree: "BSc" }],
        location: "Madrid",
        skills: [],
        jobs: [{ company: { name: "X" }, title: "Eng" }],
        renamed: "kept elsewhere",
      },
      { education: null, location: "Madrid", skills: [], jobs: [{ company: null, title: "Eng" }] },
    ),
  ).toEqual([
    { field: "education", shape: "array of object" },
    { field: "jobs[].company", shape: "object" },
  ]);
});

test("a lenient schema that blanks a returned field is recorded as dropped", async () => {
  answer({ education: [{ degree: "BSc", institution: "UPM" }], name: "A" });
  const loose = <T extends z.ZodTypeAny>(i: T) => i.nullish().catch(null);
  const res = await aiJson({
    orgId,
    feature: "resume_parse",
    system: "s",
    prompt: "p",
    schema: z.object({ education: loose(z.string()), name: loose(z.string()) }),
  });
  expect(res.ok).toBe(true);
  expect(await issues()).toEqual([
    { field: "education", kind: "dropped", shape: "array of object" },
  ]);
});

test("a CV parse with no education while the CV names a degree is recorded as missing", async () => {
  answer({ full_name: "A", education: null, skills: ["x"] });
  await parseCv(
    "Jane Doe\nEXPERIENCE\nEngineer at X\nEDUCATION\nBSc Physics, University of Leeds, 2010",
    orgId,
  );
  expect((await issues()).map((i) => [i.field, i.kind])).toEqual([["education", "missing"]]);
});

test("a CV with no education anywhere is not flagged", async () => {
  answer({ full_name: "A", education: null, skills: ["x"] });
  await parseCv("Jane Doe\nEXPERIENCE\nWarehouse operative at X, 2015-2024", orgId);
  expect(await issues()).toEqual([]);
});
