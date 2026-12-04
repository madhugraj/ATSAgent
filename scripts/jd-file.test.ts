/**
 * The requisition page's JD paths (src/lib/jd-file.server.ts): the client
 * never sends JD content to store. A person's own JD is checked server-side
 * ("is this a job description?"), filed word for word and always reviewed by
 * the department head; a draft is generated from the requisition server-side.
 * The AI gateway is mocked per feature.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";

const replies: Record<string, unknown[]> = { jd_import: [], jd_generate: [] };
const realGateway = await import("../src/lib/ai-gateway.server");
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiJson: async (opts: { feature: string; schema?: { parse: (v: unknown) => unknown } }) => {
    const next = replies[opts.feature]?.shift();
    if (!next) return { ok: false, status: 500, message: `unexpected ${opts.feature}` };
    return {
      ok: true,
      data: opts.schema ? opts.schema.parse(next) : next,
      model: "m",
      provider: "openai",
      usage: null,
    };
  },
}));

const { db } = await import("../src/server/db");
const { jobDescriptions, organizations, requisitions, users } = await import("../drizzle/schema");
const { draftAndFileJd, importAndFileOwnJd } = await import("../src/lib/jd-file.server");

const stamp = Date.now();
let orgId = "";
let userId = "";
let reqId = "";
const actor = () => ({ orgId, userId, memberEmail: `jdfile-${stamp}@test.local` });

const OWN_JD = [
  "# Plant Reliability Engineer",
  "",
  "We keep a 24x7 bottling plant running.",
  "",
  "## What you will do",
  "- Own preventive maintenance for the filling lines and the SCADA alarms.",
  "- Lead root-cause analysis after every unplanned stop.",
  "",
  "## What you bring",
  "- 5+ years in plant maintenance; SCADA; PLCs.",
].join("\n");

const imported = (over: Record<string, unknown> = {}) => ({
  is_job_description: true,
  not_job_description_reason: "",
  detected_title: "Plant Reliability Engineer",
  purpose: "Keep the plant running.",
  responsibilities: "- Preventive maintenance\n- Root-cause analysis",
  must_have: ["SCADA", "PLC"],
  good_to_have: ["Six Sigma"],
  qualifications: "",
  success_factors: "",
  reporting_to: "",
  experience_min: 5,
  experience_max: 8,
  ...over,
});

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing to run against a non-local database host");
  const [u] = await db
    .insert(users)
    .values({ email: `jdfile-${stamp}@test.local` })
    .returning();
  userId = u!.id;
  const [o] = await db
    .insert(organizations)
    .values({ name: "JD file", slug: `jdfile-${stamp}`, status: "active" })
    .returning();
  orgId = o!.id;
  // A one-level organisation: the requisition's approval would cover a drafted JD.
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId,
      code: `REQ-JDF-${stamp}`,
      title: "Plant Reliability Engineer",
      location: "Pune",
      status: "approved",
      approvalLevels: 1,
      experienceMin: 0,
      experienceMax: 0,
      createdBy: userId,
    } as never)
    .returning();
  reqId = r!.id;
});

beforeEach(() => {
  replies.jd_import = [];
  replies.jd_generate = [];
});

afterAll(async () => {
  if (orgId) await db.delete(organizations).where(eq(organizations.id, orgId));
  if (userId) await db.delete(users).where(eq(users.id, userId));
});

const versions = () =>
  db.select().from(jobDescriptions).where(eq(jobDescriptions.requisitionId, reqId));

test("a document that is not a job description files nothing", async () => {
  replies.jd_import!.push(
    imported({ is_job_description: false, not_job_description_reason: "A tender proposal." }),
  );
  await expect(
    importAndFileOwnJd(actor(), { requisitionId: reqId, jdText: OWN_JD }),
  ).rejects.toThrow();
  expect(await versions()).toHaveLength(0);
});

test("too short to be a JD is refused before any AI call", async () => {
  await expect(
    importAndFileOwnJd(actor(), { requisitionId: reqId, jdText: "Sales manager, 5 yrs" }),
  ).rejects.toThrow("too short");
  expect(await versions()).toHaveLength(0);
});

test("an own JD is filed word for word and goes to the department head even at one level; blanks are filled", async () => {
  replies.jd_import!.push(imported());
  const r = await importAndFileOwnJd(actor(), { requisitionId: reqId, jdText: OWN_JD });
  expect(r.status).toBe("pending_dh");
  const [v] = await versions();
  expect(v!.fullText).toBe(OWN_JD);
  expect(v!.status).toBe("pending_dh");
  const [req] = await db.select().from(requisitions).where(eq(requisitions.id, reqId));
  expect(req!.mustHaveSkills).toEqual(["SCADA", "PLC"]);
  expect(req!.experienceMin).toBe(5);
});

test("another organisation's requisition is not found", async () => {
  replies.jd_import!.push(imported());
  const other = crypto.randomUUID();
  await expect(
    importAndFileOwnJd({ ...actor(), orgId: other }, { requisitionId: reqId, jdText: OWN_JD }),
  ).rejects.toThrow("Requisition not found");
});

test("a draft is generated from the requisition server-side and filed", async () => {
  replies.jd_generate!.push({
    purpose: "Keep the plant running.",
    responsibilities: "- Preventive maintenance",
    must_have: ["SCADA"],
    good_to_have: [],
    qualifications: "",
    success_factors: "",
    reporting_to: "",
    full_text: "# Plant Reliability Engineer\n\nDrafted.",
  });
  const r = await draftAndFileJd(actor(), { requisitionId: reqId });
  expect(r.version).toBe(2);
  const all = await versions();
  expect(all.find((v) => v.version === 2)?.fullText).toContain("Drafted.");
});
