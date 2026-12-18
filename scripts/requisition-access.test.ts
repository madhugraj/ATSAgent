import { readFileSync } from "node:fs";
/**
 * Requisition access (recruiter test findings TC-43, NEW-R18, TC-29, TC-30, TC-40):
 *  - budget and pay band reach only the role's creator, its hiring manager,
 *    department heads, HR heads, the CBO and owners — through the list and
 *    detail reads the pages use; everyone else gets nulls and `pay_hidden`;
 *  - only the owner, HR head and CBO read the team roster;
 *  - the person who raised a requisition corrects it while it waits for the
 *    department head and no one has approved it (audited), nobody else does;
 *  - pasted JD text goes through the file import path with paste wording;
 *  - a server validation failure becomes one plain sentence.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/requisition-access.test.ts
 */
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { listRequisitionsCore, getRequisitionCore } = await import("../src/lib/queries.functions");
const { canSeePayFor } = await import("../src/server/pay-visibility.server");
const { listMembersCore } = await import("../src/lib/org.functions");
const { editRequisitionInApprovalCore } = await import("../src/lib/requisitions.server");
const { importJdFileCore } = await import("../src/lib/jd-import.server");
const { approvalRecordedThisRound } = await import("../src/lib/requisition-correction");
const { validationMessage, errorToastMessage } = await import("../src/lib/errors");
const { PASTED_JD_FILE } = await import("../src/lib/jd-requirements");

const stamp = Date.now();
let orgId = "";
const ids: Record<string, string> = {};
const memberIds: Record<string, string> = {};
let reqId = "";
let otherReqId = "";
const userIds: string[] = [];

const caller = (who: string) => ({ orgId, userId: ids[who]!, isOwner: who === "owner" });
const actor = (who: string) => ({
  orgId,
  userId: ids[who]!,
  memberEmail: `${who}-${stamp}@x.test`,
});

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "Req access", slug: `req-access-${stamp}`, status: "active" })
    .returning();
  orgId = org!.id;
  const people: [string, (typeof S.appRoleEnum.enumValues)[number] | null][] = [
    ["owner", null],
    ["creator", "recruiter"],
    ["recruiter", "recruiter"],
    ["hr", "hr_head"],
    ["dh", "department_head"],
    ["hm", "hiring_manager"],
  ];
  for (const [who, role] of people) {
    const email = `${who}-${stamp}@x.test`;
    const [u] = await db.insert(S.users).values({ email }).returning({ id: S.users.id });
    ids[who] = u!.id;
    userIds.push(u!.id);
    const [m] = await db
      .insert(S.orgMembers)
      .values({ orgId, userId: u!.id, email, status: "active", isOwner: who === "owner" })
      .returning({ id: S.orgMembers.id });
    memberIds[who] = m!.id;
    if (role) await db.insert(S.userRoles).values({ orgId, userId: u!.id, role });
  }
  const [req] = await db
    .insert(S.requisitions)
    .values({
      orgId,
      code: `RA-${stamp}`,
      title: "Imported Java Engineer",
      status: "pending_dh",
      budgetCtc: "1800000",
      ctcBandMin: "1500000",
      ctcBandMax: "2100000",
      createdBy: ids["creator"]!,
    })
    .returning();
  reqId = req!.id;
  const [other] = await db
    .insert(S.requisitions)
    .values({
      orgId,
      code: `RB-${stamp}`,
      title: "Data Analyst",
      status: "approved",
      budgetCtc: "900000",
      ctcBandMin: "800000",
      ctcBandMax: "1000000",
      createdBy: ids["owner"]!,
      hiringManagerMemberId: memberIds["hm"]!,
    })
    .returning();
  otherReqId = other!.id;
});

afterAll(async () => {
  await db.delete(S.auditLog).where(eq(S.auditLog.orgId, orgId));
  await db.delete(S.organizations).where(eq(S.organizations.id, orgId));
  await db.delete(S.users).where(inArray(S.users.id, userIds));
});

describe("budget and pay band visibility (TC-43)", () => {
  const band = (r: Record<string, unknown> | null | undefined) => ({
    budget: r?.["budget_ctc"] ?? null,
    min: r?.["ctc_band_min"] ?? null,
    max: r?.["ctc_band_max"] ?? null,
    hidden: r?.["pay_hidden"],
  });

  test("a recruiter who did not raise the role gets nulls through list and detail", async () => {
    const list = await listRequisitionsCore(caller("recruiter"));
    const row = list.find((r) => r["id"] === reqId);
    expect(band(row)).toEqual({ budget: null, min: null, max: null, hidden: true });
    const one = await getRequisitionCore(caller("recruiter"), reqId);
    expect(band(one)).toEqual({ budget: null, min: null, max: null, hidden: true });
    // Everything else still arrives.
    expect(one?.["title"]).toBe("Imported Java Engineer");
    expect(await canSeePayFor(caller("recruiter"), reqId)).toBe(false);
  });

  test("the creator, an HR head, a department head and the owner see it", async () => {
    for (const who of ["creator", "hr", "dh", "owner"]) {
      const one = await getRequisitionCore(caller(who), reqId);
      expect(band(one)).toEqual({
        budget: "1800000.00",
        min: "1500000.00",
        max: "2100000.00",
        hidden: false,
      });
      const row = (await listRequisitionsCore(caller(who))).find((r) => r["id"] === reqId);
      expect(row?.["budget_ctc"]).toBe("1800000.00");
    }
  });

  test("the role's own hiring manager sees its pay, not another role's", async () => {
    const list = await listRequisitionsCore(caller("hm"));
    expect(list.find((r) => r["id"] === otherReqId)?.["ctc_band_max"]).toBe("1000000.00");
    expect(list.find((r) => r["id"] === reqId)?.["ctc_band_max"]).toBeNull();
    // The creator of one role does not see another role's pay.
    const creatorView = await getRequisitionCore(caller("creator"), otherReqId);
    expect(creatorView?.["pay_hidden"]).toBe(true);
  });

  test("only those who see a role's pay may set it", async () => {
    expect(await canSeePayFor(caller("recruiter"), otherReqId)).toBe(false);
    expect(await canSeePayFor(caller("hm"), otherReqId)).toBe(true);
    expect(await canSeePayFor(caller("hr"), otherReqId)).toBe(true);
  });
});

describe("team roster (NEW-R18)", () => {
  test("a recruiter is refused; the owner and the HR head get it", async () => {
    await expect(listMembersCore(ids["recruiter"]!)).rejects.toThrow(
      /owner, the HR head or the CBO/,
    );
    const forHr = await listMembersCore(ids["hr"]!);
    expect(forHr.length).toBe(6);
    const forOwner = await listMembersCore(ids["owner"]!);
    expect(forOwner.map((m) => m.email)).toContain(`recruiter-${stamp}@x.test`);
  });
});

describe("the creator corrects a requisition before approval (TC-29)", () => {
  test("another recruiter cannot correct it", async () => {
    await expect(
      editRequisitionInApprovalCore(actor("recruiter"), reqId, { title: "Java Engineer" }),
    ).rejects.toThrow(/approver at this step/);
  });

  test("the creator can while it is pending_dh, and it is audited with the fields", async () => {
    const res = await editRequisitionInApprovalCore(actor("creator"), reqId, {
      title: "Senior Java Engineer",
      ctcBandMax: 2200000,
    });
    expect(res.changed).toEqual(["role", "CTC band"]);
    const [r] = await db.select().from(S.requisitions).where(eq(S.requisitions.id, reqId));
    expect(r!.status).toBe("pending_dh");
    expect(r!.title).toBe("Senior Java Engineer");
    const trail = r!.approvalTrail as { decision?: string; by?: string }[];
    expect(trail.at(-1)).toMatchObject({ decision: "edited", by: "creator" });
    const [audit] = await db
      .select()
      .from(S.auditLog)
      .where(
        and(
          eq(S.auditLog.orgId, orgId),
          eq(S.auditLog.action, "requisition.edited_in_approval"),
          eq(S.auditLog.entityId, reqId),
        ),
      );
    expect(audit!.detail).toMatchObject({ fields: ["role", "CTC band"], byCreator: true });
  });

  test("approval recorded this round closes the creator's window", () => {
    expect(approvalRecordedThisRound([])).toBe(false);
    expect(approvalRecordedThisRound([{ from: "draft", to: "pending_dh" }])).toBe(false);
    expect(approvalRecordedThisRound([{ from: "pending_dh", to: "pending_hr" }])).toBe(true);
    // Sent back and resubmitted: earlier approvals no longer count.
    expect(
      approvalRecordedThisRound([
        { from: "pending_dh", to: "pending_hr" },
        { from: "pending_hr", to: "draft" },
        { from: "draft", to: "pending_dh" },
      ]),
    ).toBe(false);
  });

  test("once it is past the department head, the creator cannot", async () => {
    await db
      .update(S.requisitions)
      .set({ status: "pending_hr" })
      .where(eq(S.requisitions.id, reqId));
    await expect(
      editRequisitionInApprovalCore(actor("creator"), reqId, { title: "Lead Java Engineer" }),
    ).rejects.toThrow(/approver at this step/);
  });
});

describe("pasted JD text (TC-30)", () => {
  test("goes through the file import and is refused with paste wording when too short", async () => {
    const importId = crypto.randomUUID();
    const res = await importJdFileCore(actor("creator"), {
      importId,
      fileName: PASTED_JD_FILE,
      text: "Java developer",
    });
    expect(res.status).toBe("error");
    expect((res as { error?: string }).error).toMatch(/pasted text is too short/);
    const [item] = await db
      .select()
      .from(S.jdImportItems)
      .where(and(eq(S.jdImportItems.orgId, orgId), eq(S.jdImportItems.importId, importId)));
    expect(item!.fileName).toBe(PASTED_JD_FILE);
  });
});

describe("plain validation messages (TC-40)", () => {
  const zod = (issues: unknown[]) => new Error(JSON.stringify(issues, null, 2));
  test("a too-short title becomes one sentence, not JSON", () => {
    const e = zod([
      {
        origin: "string",
        code: "too_small",
        minimum: 2,
        inclusive: true,
        path: ["title"],
        message: "Too small: expected string to have >=2 characters",
      },
    ]);
    expect(errorToastMessage(e, "Could not save")).toBe("Title must have at least 2 characters.");
  });
  test("numbers, long text and plain messages", () => {
    expect(
      validationMessage(
        JSON.stringify([{ origin: "number", code: "too_small", minimum: 1, path: ["openings"] }]),
      ),
    ).toBe("Openings must be at least 1.");
    expect(
      validationMessage(
        JSON.stringify([{ origin: "string", code: "too_big", maximum: 200, path: ["title"] }]),
      ),
    ).toBe("Title can have at most 200 characters.");
    expect(errorToastMessage(new Error("Requisition not found."), "x")).toBe(
      "Requisition not found.",
    );
    expect(validationMessage("[not json")).toBeNull();
  });
});

describe("scoring reads the pay band from the database (TC-43 follow-up)", () => {
  test("single and bulk scoring replace the browser's band with the requisition's own", () => {
    const fns = readFileSync("src/lib/matching.functions.ts", "utf8");
    expect(fns).toContain("ctcBandMin: requisitions.ctcBandMin");
    expect(fns.match(/const jd = withServerBand\(data\.jd, band\)/g)?.length).toBe(2);
    expect(fns).not.toMatch(/jd: data\.jd,/);
  });
});
