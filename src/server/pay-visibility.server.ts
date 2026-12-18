/**
 * Budget and pay-band visibility for requisitions (owner decision TC-43).
 *
 * A requisition's budget CTC and CTC band are shown only to:
 *  - the person who raised it (`created_by`),
 *  - its hiring manager (`hiring_manager_member_id`) — the role's owner,
 *  - department heads, HR heads and the CBO (the approvers),
 *  - organisation owners (the admin).
 * Everyone else gets those fields as null plus `payHidden: true`. There is no
 * per-requisition recruiter assignment in the schema, so a recruiter who did
 * not raise the role does not see its pay.
 *
 * This only shapes what goes over the wire. Server-side logic that needs the
 * band (offer gates, logistics, agents) keeps reading it from the database.
 */
import { and, eq, inArray } from "drizzle-orm";

import { db } from "./db";
import { orgMembers, requisitions, userRoles } from "@db/schema";

/** The requisition columns that carry pay (camelCase, as drizzle returns them). */
export const PAY_FIELDS = ["budgetCtc", "ctcBandMin", "ctcBandMax"] as const;

/** Roles that see every requisition's pay. Owners pass regardless. */
export const PAY_ROLES = ["department_head", "hr_head", "president_cbo"] as const;

export type PayViewer = {
  userId: string;
  /** This member's org_members id (matches `hiring_manager_member_id`). */
  memberId: string | null;
  /** Owner or one of PAY_ROLES: sees every requisition's pay. */
  all: boolean;
};

type Caller = { orgId: string; userId: string; isOwner?: boolean | undefined };

/** Resolve once per request what this caller may see. */
export async function payViewerOf(caller: Caller): Promise<PayViewer> {
  const [member] = await db
    .select({ id: orgMembers.id, isOwner: orgMembers.isOwner })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, caller.orgId), eq(orgMembers.userId, caller.userId)))
    .limit(1);
  let all = Boolean(caller.isOwner || member?.isOwner);
  if (!all) {
    const [role] = await db
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(
        and(
          eq(userRoles.orgId, caller.orgId),
          eq(userRoles.userId, caller.userId),
          inArray(userRoles.role, [...PAY_ROLES]),
        ),
      )
      .limit(1);
    all = Boolean(role);
  }
  return { userId: caller.userId, memberId: member?.id ?? null, all };
}

type PayOwnerFields = {
  createdBy?: string | null | undefined;
  hiringManagerMemberId?: string | null | undefined;
};

/** Whether this viewer may see this requisition's budget and band. */
export function canSeePay(viewer: PayViewer, r: PayOwnerFields): boolean {
  if (viewer.all) return true;
  if (r.createdBy && r.createdBy === viewer.userId) return true;
  if (viewer.memberId && r.hiringManagerMemberId === viewer.memberId) return true;
  return false;
}

/**
 * A requisition row (camelCase) with its pay nulled for a viewer who may not
 * see it, and `payHidden` set either way.
 */
export function redactPay<T extends PayOwnerFields>(
  row: T,
  viewer: PayViewer,
): T & { payHidden: boolean } {
  if (canSeePay(viewer, row)) return { ...row, payHidden: false };
  const out: Record<string, unknown> = { ...row, payHidden: true };
  for (const k of PAY_FIELDS) if (k in out) out[k] = null;
  return out as T & { payHidden: boolean };
}

/** Whether the caller may see (and so set) one requisition's pay; false when it is not in the org. */
export async function canSeePayFor(caller: Caller, requisitionId: string): Promise<boolean> {
  const [r] = await db
    .select({
      createdBy: requisitions.createdBy,
      hiringManagerMemberId: requisitions.hiringManagerMemberId,
    })
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.orgId, caller.orgId)))
    .limit(1);
  if (!r) return false;
  return canSeePay(await payViewerOf(caller), r);
}
