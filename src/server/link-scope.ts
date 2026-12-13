/**
 * Public links (offer, slot, upload, scorecard…) carry a token instead of a
 * session. `linkOrg` resolves the one organisation a token belongs to with a
 * single system-scope lookup, so the handler can run inside `withOrg` for
 * that organisation only (docs/security/rls-design.md §2b). Handlers keep
 * their own token, expiry and state checks.
 */
import { createHash } from "node:crypto";

import { eq, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import {
  candidateAssessments,
  compensationRequests,
  documentUploadLinks,
  interviewConfirmations,
  interviewSlotOffers,
  offerNegotiations,
  offers,
  panelists,
  panelistScorecardLinks,
  requisitions,
} from "@db/schema";

import { db } from "./db";
import { withSystem } from "./org-scope";

const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

type Link = {
  table: PgTable & { orgId: PgColumn };
  key: PgColumn;
  /** Input field holding the token / id. */
  field: "token" | "requisitionId";
  hashed?: boolean;
};

export const LINKS = {
  offer: { table: offers, key: offers.responseToken, field: "token" },
  slot: { table: interviewSlotOffers, key: interviewSlotOffers.token, field: "token" },
  negotiation: { table: offerNegotiations, key: offerNegotiations.token, field: "token" },
  compensation: { table: compensationRequests, key: compensationRequests.token, field: "token" },
  confirmation: {
    table: interviewConfirmations,
    key: interviewConfirmations.token,
    field: "token",
  },
  assessment: { table: candidateAssessments, key: candidateAssessments.token, field: "token" },
  scorecard: {
    table: panelistScorecardLinks,
    key: panelistScorecardLinks.tokenHash,
    field: "token",
    hashed: true,
  },
  upload: {
    table: documentUploadLinks,
    key: documentUploadLinks.tokenHash,
    field: "token",
    hashed: true,
  },
  panelistMobile: {
    table: panelists,
    key: panelists.mobileTokenHash,
    field: "token",
    hashed: true,
  },
  /** Public careers page: the requisition id names the organisation. */
  job: { table: requisitions, key: requisitions.id, field: "requisitionId" },
} satisfies Record<string, Link>;

export type LinkKind = keyof typeof LINKS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The organisation owning the link in `input`, or null when unknown. */
export async function linkOrg(kind: LinkKind, input: unknown): Promise<string | null> {
  const link: Link = LINKS[kind];
  const raw = (input as Record<string, unknown> | null | undefined)?.[link.field];
  if (typeof raw !== "string" || raw.length < 8 || raw.length > 200) return null;
  if (link.field === "requisitionId" && !UUID.test(raw)) return null;
  const where: SQL = eq(link.key, link.hashed ? sha256(raw) : raw);
  const [row] = await withSystem(() =>
    db.select({ orgId: link.table.orgId }).from(link.table).where(where).limit(1),
  );
  return (row?.orgId as string | undefined) ?? null;
}
