/**
 * Private document-upload links for pre-onboarding.
 *
 *   TA / the Offer agent ─▶ issueUploadLink ─▶ /documents/<token> in the
 *   document-request email ─▶ the candidate uploads each document against its
 *   slot ─▶ storeOnboardingDocument (source "upload_link") ─▶ the same
 *   extraction and HR validation as every other route in.
 *
 * The link names the application, so who sent a file is never guessed from a
 * mail address or a file name. Only the SHA-256 of the token is stored, one
 * live link per application (issuing a new one revokes the last), and every
 * link expires. The candidate never sees a stored file or an extracted figure —
 * only which documents are received, accepted or asked for again.
 *
 * Tenant isolation: member-facing calls take orgId from the verified caller
 * context; public calls resolve orgId from the token row and use it on every
 * query after that.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";

import { db } from "../server/db";
import { env } from "../server/env";
import { writeAudit } from "../server/audit";
import {
  applications,
  candidates,
  documentUploadLinks,
  offers,
  onboardingDocuments,
  organizations,
  requisitions,
} from "@db/schema";

/** Days a link stays open unless revoked. */
export const LINK_DAYS = 14;
/** Files one link accepts in total — bounds storage and extraction spend. */
export const MAX_LINK_UPLOADS = 40;
/** 15 MB per file, 40 MB for a zip of proofs (same limits as TA uploads). */
export const MAX_FILE_BYTES = 15_000_000;
export const MAX_ARCHIVE_BYTES = 40_000_000;
export const ALLOWED_EXT = /\.(pdf|jpe?g|png|webp|heic|docx?|zip)$/i;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const uploadLinkUrl = (token: string) =>
  `${env.PUBLIC_SITE_URL.replace(/\/$/, "")}/documents/${token}`;

/**
 * Issue (or re-issue) the application's upload link. Any earlier live link is
 * revoked: the newest email carries the only working link.
 */
export async function issueUploadLink(input: {
  orgId: string;
  applicationId: string;
  docTypes: string[];
  actor: string;
  actorUserId?: string | null;
  days?: number;
}): Promise<{ url: string; expiresAt: Date }> {
  const [app] = await db
    .select({ id: applications.id, candidateId: applications.candidateId })
    .from(applications)
    .where(and(eq(applications.id, input.applicationId), eq(applications.orgId, input.orgId)))
    .limit(1);
  if (!app) throw new Error("Application not found");

  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + (input.days ?? LINK_DAYS) * 864e5);
  const row = await db.transaction(async (tx) => {
    await tx
      .update(documentUploadLinks)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(documentUploadLinks.orgId, input.orgId),
          eq(documentUploadLinks.applicationId, app.id),
          isNull(documentUploadLinks.revokedAt),
        ),
      );
    const [r] = await tx
      .insert(documentUploadLinks)
      .values({
        orgId: input.orgId,
        applicationId: app.id,
        candidateId: app.candidateId,
        tokenHash: hashToken(token),
        docTypes: [...new Set(input.docTypes)],
        expiresAt,
        createdBy: input.actor,
      })
      .returning({ id: documentUploadLinks.id });
    return r;
  });
  await writeAudit({
    actor: input.actor,
    actorUserId: input.actorUserId ?? null,
    orgId: input.orgId,
    action: "document_upload_link.issued",
    entityType: "document_upload_link",
    entityId: row?.id ?? null,
    detail: { applicationId: app.id, docTypes: input.docTypes, expiresAt },
  });
  return { url: uploadLinkUrl(token), expiresAt };
}

/** Close every live link for the application. */
export async function revokeUploadLinks(input: {
  orgId: string;
  applicationId: string;
  actor: string;
  actorUserId?: string | null;
}): Promise<{ revoked: number }> {
  const rows = await db
    .update(documentUploadLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(documentUploadLinks.orgId, input.orgId),
        eq(documentUploadLinks.applicationId, input.applicationId),
        isNull(documentUploadLinks.revokedAt),
      ),
    )
    .returning({ id: documentUploadLinks.id });
  if (rows.length)
    await writeAudit({
      actor: input.actor,
      actorUserId: input.actorUserId ?? null,
      orgId: input.orgId,
      action: "document_upload_link.revoked",
      entityType: "application",
      entityId: input.applicationId,
      detail: { revoked: rows.length },
    });
  return { revoked: rows.length };
}

/** The live link's state for TA / HR (never the token itself — only its hash is kept). */
export async function uploadLinkStatus(orgId: string, applicationId: string) {
  const [row] = await db
    .select({
      expiresAt: documentUploadLinks.expiresAt,
      revokedAt: documentUploadLinks.revokedAt,
      uploads: documentUploadLinks.uploads,
      lastUploadAt: documentUploadLinks.lastUploadAt,
      createdAt: documentUploadLinks.createdAt,
    })
    .from(documentUploadLinks)
    .where(
      and(
        eq(documentUploadLinks.orgId, orgId),
        eq(documentUploadLinks.applicationId, applicationId),
      ),
    )
    .orderBy(desc(documentUploadLinks.createdAt))
    .limit(1);
  if (!row) return null;
  const live = !row.revokedAt && row.expiresAt > new Date();
  return { ...row, live };
}

type LinkRow = typeof documentUploadLinks.$inferSelect;

async function openLink(token: string, now = new Date()): Promise<LinkRow> {
  const [row] = await db
    .select()
    .from(documentUploadLinks)
    .where(eq(documentUploadLinks.tokenHash, hashToken(token)))
    .limit(1);
  if (!row || row.revokedAt || row.expiresAt <= now)
    throw new Error(
      "This upload link has closed. Reply to the hiring team's email and they will send you a new one.",
    );
  return row;
}

export type UploadSlot = {
  key: string;
  label: string;
  hint: string;
  required: boolean;
  /** received: waiting for HR · accepted: verified · again: HR asked for a new copy · missing */
  state: "missing" | "received" | "accepted" | "again";
  /** HR's reason when a copy was not accepted. */
  note: string | null;
  files: number;
};

/** Public: what the upload page shows behind a token. */
export async function publicUploadView(token: string) {
  const link = await openLink(token);
  const [ctx] = await db
    .select({
      candidateName: candidates.fullName,
      jobTitle: requisitions.title,
      orgName: organizations.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, applications.orgId))
    .where(and(eq(applications.id, link.applicationId), eq(applications.orgId, link.orgId)))
    .limit(1);
  if (!ctx) throw new Error("This upload link has closed.");

  const { DOC_TYPES } = await import("./onboarding.server");
  const docs = await db
    .select({
      docType: onboardingDocuments.docType,
      status: onboardingDocuments.status,
      reviewNote: onboardingDocuments.reviewNote,
      createdAt: onboardingDocuments.createdAt,
    })
    .from(onboardingDocuments)
    .where(
      and(
        eq(onboardingDocuments.orgId, link.orgId),
        eq(onboardingDocuments.applicationId, link.applicationId),
      ),
    )
    .orderBy(desc(onboardingDocuments.createdAt));

  const asked = new Set(link.docTypes ?? []);
  const slots: UploadSlot[] = DOC_TYPES.filter(
    (d) => asked.has(d.key) || d.required || docs.some((x) => x.docType === d.key),
  ).map((d) => {
    const mine = docs.filter((x) => x.docType === d.key);
    const latest = mine[0];
    const state: UploadSlot["state"] = mine.some((x) => x.status === "verified")
      ? "accepted"
      : mine.some((x) => x.status === "pending")
        ? "received"
        : latest?.status === "rejected"
          ? "again"
          : "missing";
    return {
      key: d.key,
      label: d.label,
      hint: d.hint,
      required: d.required || asked.has(d.key),
      state,
      note: state === "again" ? (latest?.reviewNote ?? null) : null,
      files: mine.filter((x) => x.status !== "rejected").length,
    };
  });

  return {
    candidateFirstName: ctx.candidateName?.split(/\s+/)[0] ?? null,
    jobTitle: ctx.jobTitle,
    orgName: ctx.orgName,
    expiresAt: link.expiresAt.toISOString(),
    uploadsLeft: Math.max(0, MAX_LINK_UPLOADS - link.uploads),
    slots,
  };
}

/** Public: file one upload against the link's application. */
export async function publicUpload(input: {
  token: string;
  docType: string;
  fileName: string;
  bytes: Uint8Array;
}): Promise<{ filed: number; duplicate: boolean }> {
  const link = await openLink(input.token);
  if (link.uploads >= MAX_LINK_UPLOADS)
    throw new Error(
      "This link has taken as many files as it can. Reply to the hiring team's email if something is still missing.",
    );
  if (!ALLOWED_EXT.test(input.fileName))
    throw new Error("Please upload a PDF, a photo (JPG, PNG, HEIC), a Word file or a ZIP.");
  const isArchive = /\.zip$/i.test(input.fileName);
  const limit = isArchive ? MAX_ARCHIVE_BYTES : MAX_FILE_BYTES;
  if (!input.bytes.byteLength) throw new Error("That file is empty.");
  if (input.bytes.byteLength > limit)
    throw new Error(`That file is too large (${Math.round(limit / 1_000_000)} MB maximum).`);

  const { DOC_TYPE_KEYS, expandUpload, guessDocType, storeOnboardingDocument } =
    await import("./onboarding.server");
  if (!DOC_TYPE_KEYS.includes(input.docType)) throw new Error("Unknown document type.");

  const [offer] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.orgId, link.orgId), eq(offers.applicationId, link.applicationId)))
    .orderBy(desc(offers.createdAt))
    .limit(1);

  const members = (await expandUpload(input.fileName, input.bytes)).filter(
    (m) => m.bytes.byteLength <= MAX_FILE_BYTES,
  );
  if (!members.length) throw new Error("Nothing readable was found in that file.");

  // Claim the slots first, so parallel uploads cannot run past the cap.
  const claimed = await db
    .update(documentUploadLinks)
    .set({
      uploads: sql`${documentUploadLinks.uploads} + ${members.length}`,
      lastUploadAt: new Date(),
    })
    .where(
      and(
        eq(documentUploadLinks.id, link.id),
        isNull(documentUploadLinks.revokedAt),
        gt(documentUploadLinks.expiresAt, new Date()),
        sql`${documentUploadLinks.uploads} + ${members.length} <= ${MAX_LINK_UPLOADS}`,
      ),
    )
    .returning({ id: documentUploadLinks.id });
  if (!claimed.length)
    throw new Error(
      "This link has taken as many files as it can. Reply to the hiring team's email if something is still missing.",
    );

  let filed = 0;
  let duplicate = false;
  for (const m of members) {
    const docType =
      members.length === 1 ? input.docType : guessDocType(m.fileName) || input.docType;
    const r = await storeOnboardingDocument({
      orgId: link.orgId,
      applicationId: link.applicationId,
      candidateId: link.candidateId,
      offerId: offer?.id ?? null,
      docType,
      fileName: m.fileName,
      bytes: m.bytes,
      source: "upload_link",
    });
    if (r.duplicate) duplicate = true;
    else filed++;
  }
  return { filed, duplicate };
}
