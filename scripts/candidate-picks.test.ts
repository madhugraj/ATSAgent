/**
 * An approval that names candidates (e.g. "Invite 5 past candidates") shows
 * them as named rows to tick, never as raw ids.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { candidates, organizations } = await import("../drizzle/schema");
const { candidatePicks } = await import("../src/server/agents/rejection-view.server");
const { argDetails } = await import("../src/server/desk/desk.server");

const stamp = Date.now();
let orgId = "";
let otherOrg = "";
let mine = "";
let theirs = "";

beforeAll(async () => {
  const orgs = await db
    .insert(organizations)
    .values([
      { name: "Picks", slug: `picks-${stamp}`, status: "active" },
      { name: "Picks other", slug: `picks-o-${stamp}`, status: "active" },
    ])
    .returning({ id: organizations.id });
  orgId = orgs[0]!.id;
  otherOrg = orgs[1]!.id;
  const rows = await db
    .insert(candidates)
    .values([
      {
        orgId,
        fullName: "Asha Raman",
        email: `asha-${stamp}@picks.test`,
        location: "Chennai",
        experienceYears: 5,
      },
      { orgId: otherOrg, fullName: "Not Yours", email: `ny-${stamp}@picks.test`, location: "Pune" },
    ] as never)
    .returning({ id: candidates.id });
  mine = rows[0]!.id;
  theirs = rows[1]!.id;
});

afterAll(async () => {
  await db.delete(candidates).where(inArray(candidates.id, [mine, theirs]));
  await db.delete(organizations).where(inArray(organizations.id, [orgId, otherOrg]));
});

test("named rows for the org's own candidates only; the call's other args kept", async () => {
  const picks = await candidatePicks(orgId, [
    {
      id: "t1",
      kind: "approval",
      proposedAction: {
        tool: "invite",
        args: { candidateIds: [mine, theirs], requisitionId: "r" },
      },
    },
  ]);
  const p = picks.get("t1")!;
  expect(p.rows).toEqual([{ id: mine, name: "Asha Raman", detail: "5 yrs · Chennai" }]);
  expect(JSON.parse(p.argsJson).requisitionId).toBe("r");
});

test("the details list never shows id arrays", () => {
  const d = argDetails("invite", { candidateIds: ["a"], requisitionId: "r", note: "hi" });
  expect(d.map((x) => x.label.toLowerCase())).toEqual(["note"]);
});
