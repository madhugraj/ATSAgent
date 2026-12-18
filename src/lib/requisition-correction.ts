/**
 * When the person who raised a requisition may still correct it themselves
 * (TC-29): while it waits for the department head and no approval has been
 * given in this round. Pure, so the server check and the page agree.
 */
type TrailEntry = { from?: unknown; to?: unknown; decision?: unknown };

const APPROVED_TO = new Set(["pending_hr", "pending_cbo", "approved"]);

/** Whether an approval was recorded since the requisition was last sent back (or ever). */
export function approvalRecordedThisRound(trail: unknown): boolean {
  const entries = (Array.isArray(trail) ? trail : []) as TrailEntry[];
  let start = 0;
  entries.forEach((e, i) => {
    if (e && e.to === "draft") start = i + 1;
  });
  return entries.slice(start).some((e) => e && typeof e.to === "string" && APPROVED_TO.has(e.to));
}

export function creatorMayCorrect(
  r: { status: string; createdBy: string | null; approvalTrail: unknown },
  userId: string,
): boolean {
  return (
    r.status === "pending_dh" &&
    !!r.createdBy &&
    r.createdBy === userId &&
    !approvalRecordedThisRound(r.approvalTrail)
  );
}
