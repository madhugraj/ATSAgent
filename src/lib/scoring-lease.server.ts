/**
 * Server-side in-flight guard for scoring one application (migration 0140).
 *
 * A double click, a second tab, or the background scorer reaching the same
 * application while a person scores it used to start a second AI scoring run
 * and write a second match_scores row. Now each run first claims the
 * application: the claim is a timestamp on the application row, taken only when
 * it is empty or older than SCORING_LEASE_MINUTES (a pod that died mid-run never
 * blocks the row for long), and cleared when the run ends. Works across pods
 * because the claim is one conditional UPDATE in Postgres.
 */
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";

import { applications } from "@db/schema";
import { db } from "../server/db";

/** A claim older than this is treated as abandoned (a scoring run takes a few minutes at most). */
export const SCORING_LEASE_MINUTES = 10;

export const SCORING_IN_FLIGHT_MESSAGE =
  "This candidate is already being scored. Wait for that run to finish, then look again.";

/** Claim the application for one scoring run. False when another run holds it. */
export async function claimScoring(orgId: string, applicationId: string): Promise<boolean> {
  const rows = await db
    .update(applications)
    .set({ scoringStartedAt: sql`now()` })
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.orgId, orgId),
        or(
          isNull(applications.scoringStartedAt),
          lt(
            applications.scoringStartedAt,
            sql`now() - interval '${sql.raw(String(SCORING_LEASE_MINUTES))} minutes'`,
          ),
        ),
      ),
    )
    .returning({ id: applications.id });
  return rows.length > 0;
}

/** Release the claim. Never throws: a stuck claim expires on its own. */
export async function releaseScoring(orgId: string, applicationId: string): Promise<void> {
  await db
    .update(applications)
    .set({ scoringStartedAt: null })
    .where(and(eq(applications.id, applicationId), eq(applications.orgId, orgId)))
    .catch(() => undefined);
}

/**
 * Run `fn` while holding the claim on the application. Returns `{ busy: true }`
 * without running it when another run holds the claim.
 */
export async function withScoringClaim<T>(
  orgId: string,
  applicationId: string,
  fn: () => Promise<T>,
): Promise<{ busy: true } | { busy: false; value: T }> {
  if (!(await claimScoring(orgId, applicationId))) return { busy: true };
  try {
    return { busy: false, value: await fn() };
  } finally {
    await releaseScoring(orgId, applicationId);
  }
}

/**
 * How many of a requisition's applications a scoring run holds right now
 * (claim younger than the lease).
 */
export async function scoringInProgressFor(
  orgId: string,
  requisitionId: string,
): Promise<{ count: number; applicationIds: string[] }> {
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.orgId, orgId),
        eq(applications.requisitionId, requisitionId),
        gt(
          applications.scoringStartedAt,
          sql`now() - interval '${sql.raw(String(SCORING_LEASE_MINUTES))} minutes'`,
        ),
      ),
    );
  return { count: rows.length, applicationIds: rows.map((r) => r.id) };
}
