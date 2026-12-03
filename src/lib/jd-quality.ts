/**
 * The minimum a job description must carry before it can be filed or approved:
 * what the person will do and the skills they must bring. Scoring, sourcing and
 * the must-have coverage check all read these, so a version without them (a
 * proposal, tender or brochure uploaded by mistake) must never go live.
 * Shared by the save path, the approve path and the requisition page's button.
 */
export function jdIncompleteReason(jd: {
  responsibilities?: string | null;
  must_have?: readonly string[] | null;
}): string | null {
  const missing: string[] = [];
  if (!jd.responsibilities?.trim()) missing.push("responsibilities");
  if (!(jd.must_have ?? []).some((s) => s.trim())) missing.push("must-have skills");
  if (!missing.length) return null;
  return `This JD has no ${missing.join(" or ")}. Upload or draft a complete job description before it can be approved.`;
}
