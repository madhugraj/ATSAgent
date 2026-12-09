/**
 * One candidate, one live pipeline (platform rule, every organisation).
 *
 * - A candidate who is interviewing or holding an offer in an open role is
 *   "active" there: agents never add them to another role, and people adding
 *   them are told where they already are.
 * - Closing a role closes its open applications: everyone still before an
 *   offer is kept for later with the reason "Role closed", and their waiting
 *   screening calls are cancelled — a closed role never contacts anyone again.
 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";

import { applications, requisitions } from "@db/schema";
import { db } from "@/server/db";
import type { Stage } from "./lifecycle";

/** Stages where the candidate is in a live process for a role. */
export const ACTIVE_STAGES: Stage[] = [
  "l1",
  "l2",
  "l3",
  "offer",
  "offer_pending",
  "offer_released",
  "offer_accepted",
];

/** Roles whose pipeline is live. */
const LIVE_ROLE = ["approved", "on_hold"] as const;

/** Stages closed out when their role closes (offers are left to HR). */
export const CLOSE_WITH_ROLE: Stage[] = [
  "sourced",
  "applied",
  "ai_screened",
  "shortlisted",
  "l1",
  "l2",
  "l3",
  "on_hold",
];

export const ROLE_CLOSED_REASON = "Role closed";

export type ActiveElsewhere = { code: string; title: string; stage: Stage };

/** Candidates (of these) active in another live role of the organisation. */
export async function activeElsewhere(
  orgId: string,
  candidateIds: string[],
  exceptRequisitionId: string | null,
): Promise<Map<string, ActiveElsewhere>> {
  const out = new Map<string, ActiveElsewhere>();
  if (!candidateIds.length) return out;
  const rows = await db
    .select({
      candidateId: applications.candidateId,
      code: requisitions.code,
      title: requisitions.title,
      stage: applications.stage,
    })
    .from(applications)
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .where(
      and(
        eq(applications.orgId, orgId),
        eq(requisitions.orgId, orgId),
        inArray(applications.candidateId, [...new Set(candidateIds)]),
        inArray(applications.stage, ACTIVE_STAGES),
        inArray(requisitions.status, [...LIVE_ROLE]),
        exceptRequisitionId ? ne(applications.requisitionId, exceptRequisitionId) : sql`true`,
      ),
    );
  for (const r of rows)
    if (!out.has(r.candidateId))
      out.set(r.candidateId, { code: r.code, title: r.title, stage: r.stage as Stage });
  return out;
}

/** Normalised title for duplicate-role checks. */
export const roleKey = (title: string) => title.trim().toLowerCase();

/**
 * An open role (not closed or rejected) with the same title, department and
 * location, or null. The same job in another city is a different role.
 */
export async function openRoleWithSameTitle(
  orgId: string,
  title: string,
  departmentId: string | null,
  location: string | null = null,
): Promise<{ code: string; status: string } | null> {
  const [row] = await db
    .select({ code: requisitions.code, status: requisitions.status })
    .from(requisitions)
    .where(
      and(
        eq(requisitions.orgId, orgId),
        sql`lower(trim(${requisitions.title})) = ${roleKey(title)}`,
        departmentId
          ? eq(requisitions.departmentId, departmentId)
          : sql`${requisitions.departmentId} is null`,
        sql`lower(trim(coalesce(${requisitions.location}, ''))) = ${(location ?? "").trim().toLowerCase()}`,
        sql`${requisitions.status} not in ('closed', 'rejected')`,
      ),
    )
    .limit(1);
  return row ?? null;
}
