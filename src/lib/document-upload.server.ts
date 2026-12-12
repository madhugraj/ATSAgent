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
import { lowerAgree } from "./document-checks";
import {
  ATTESTATION_VERSION,
  CONSENT_VERSION,
  attestationText,
  checkExperience,
  checkPay,
  consentText,
  experienceProblem,
  payProblem,
  type CvJob,
  type Declared,
  type DocCheck,
  type ExperienceRow,
  type PayDeclared,
} from "./document-checks";
import {
  applications,
  candidates,
  compensationDetails,
  documentUploadLinks,
  onboardingDeclarations,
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
  later: boolean;
  /**
   * received: waiting for HR · accepted: verified · again: HR asked for a new copy ·
   * fix: a check failed on the latest file (or payslip months are missing) · missing
   */
  state: "missing" | "received" | "accepted" | "again" | "fix";
  /** HR's reason when a copy was not accepted. */
  note: string | null;
  files: { fileName: string; checks: { label: string; status: string; detail: string }[] }[];
  /** Payslips only: do the files cover the last three months? */
  coverage: { ok: boolean; expected: string; missing: string } | null;
};

/** Public: what the upload page shows behind a token. */
export async function publicUploadView(token: string) {
  const link = await openLink(token);
  const [ctx] = await db
    .select({
      candidateName: candidates.fullName,
      jobTitle: requisitions.title,
      orgName: organizations.name,
      country: organizations.hqCountry,
      currency: organizations.currency,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .innerJoin(organizations, eq(organizations.id, applications.orgId))
    .where(and(eq(applications.id, link.applicationId), eq(applications.orgId, link.orgId)))
    .limit(1);
  if (!ctx) throw new Error("This upload link has closed.");

  const { DOC_TYPES } = await import("./onboarding.server");
  const { idTypesFor, payslipCoverage, payslipMonths } = await import("./document-checks");
  const docs = await db
    .select({
      docType: onboardingDocuments.docType,
      status: onboardingDocuments.status,
      reviewNote: onboardingDocuments.reviewNote,
      fileName: onboardingDocuments.fileName,
      checks: onboardingDocuments.checks,
      extracted: onboardingDocuments.extracted,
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
  const decl = await declarationFor(link);
  const slots: UploadSlot[] = DOC_TYPES.filter(
    (d) => asked.has(d.key) || d.required || docs.some((x) => x.docType === d.key),
  ).map((d) => {
    const mine = docs.filter((x) => x.docType === d.key);
    const latest = mine[0];
    const live = mine.filter((x) => x.status !== "rejected");
    // What the candidate sees: the checks on each live file, never HR's own notes.
    const files = live.slice(0, 6).map((x) => ({
      fileName: x.fileName,
      checks: ((x.checks ?? []) as DocCheck[])
        .filter((c) => c.key !== "concern")
        .map(({ label, status, detail }) => ({ label, status, detail })),
    }));
    const failing = live.length > 0 && files[0]!.checks.some((c) => c.status === "fail");
    let coverage: UploadSlot["coverage"] = null;
    if (d.key === "payslip" && live.length) {
      const c = payslipCoverage(live.flatMap((x) => payslipMonths(x.extracted as never)));
      coverage = { ok: c.ok, expected: c.label(c.expected), missing: c.label(c.missing) };
    }
    const state: UploadSlot["state"] = mine.some((x) => x.status === "verified")
      ? "accepted"
      : failing || (coverage && !coverage.ok)
        ? "fix"
        : live.length
          ? "received"
          : latest?.status === "rejected"
            ? "again"
            : "missing";
    return {
      key: d.key,
      label: d.label,
      hint: d.hint,
      required: d.required || asked.has(d.key),
      /** Required, but due once the offer is accepted. */
      later: !!d.afterAcceptance,
      state,
      note: state === "again" ? (latest?.reviewNote ?? null) : null,
      files,
      coverage,
    };
  });

  return {
    candidateFirstName: ctx.candidateName?.split(/\s+/)[0] ?? null,
    jobTitle: ctx.jobTitle,
    orgName: ctx.orgName,
    expiresAt: link.expiresAt.toISOString(),
    idTypes: idTypesFor(ctx.country).map((t) => ({
      key: t.key,
      label: t.label,
      example: t.example,
    })),
    uploadsLeft: Math.max(0, MAX_LINK_UPLOADS - link.uploads),
    slots,
    sentToHrAt: decl?.sentToHrAt?.toISOString() ?? null,
    attestation: attestationText(ctx.orgName),
    // Ready to send: consent, details and every before-release document received.
    canSubmit:
      !!decl?.consentAt &&
      !!decl?.submittedAt &&
      !!decl?.education &&
      slots.every(
        (s) => !s.required || s.later || s.state === "received" || s.state === "accepted",
      ),
    consent: {
      given: !!decl?.consentAt,
      text: consentText(ctx.orgName),
    },
    currency: ctx.currency ?? "INR",
    details: decl?.submittedAt
      ? {
          experience: (decl.experience ?? []) as ExperienceRow[],
          noExperience: Array.isArray(decl.experience) && decl.experience.length === 0,
          pay: (decl.pay ?? null) as PayDeclared | null,
          education: (decl.education ?? null) as Declared | null,
          // The candidate sees where their entries differ from the CV and pay form.
          checks: ((decl.checks ?? []) as DocCheck[]).map(({ label, status, detail }) => ({
            label,
            status,
            detail,
          })),
        }
      : null,
  };
}

async function declarationFor(link: LinkRow) {
  const [row] = await db
    .select()
    .from(onboardingDeclarations)
    .where(
      and(
        eq(onboardingDeclarations.orgId, link.orgId),
        eq(onboardingDeclarations.applicationId, link.applicationId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Public: the candidate agrees to collection and verification. Audited. */
export async function publicConsent(token: string): Promise<{ ok: true }> {
  const link = await openLink(token);
  const [cand] = await db
    .select({ email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.id, link.candidateId), eq(candidates.orgId, link.orgId)))
    .limit(1);
  const now = new Date();
  await db
    .insert(onboardingDeclarations)
    .values({
      orgId: link.orgId,
      applicationId: link.applicationId,
      candidateId: link.candidateId,
      consentAt: now,
      consentVersion: CONSENT_VERSION,
    })
    .onConflictDoUpdate({
      target: [onboardingDeclarations.orgId, onboardingDeclarations.applicationId],
      set: { consentAt: now, consentVersion: CONSENT_VERSION, updatedAt: now },
    });
  await writeAudit({
    actor: cand?.email ? `candidate:${cand.email}` : "candidate",
    orgId: link.orgId,
    action: "onboarding.consent_given",
    entityType: "application",
    entityId: link.applicationId,
    detail: { version: CONSENT_VERSION },
  });
  return { ok: true };
}

/**
 * Public: the candidate's employment history and current pay. Checked against
 * the CV and the pay & availability form; the result is stored for HR and the
 * agent, and shown back to the candidate.
 */
export async function publicDeclare(input: {
  token: string;
  experience: ExperienceRow[];
  noExperience: boolean;
  pay: PayDeclared | null;
  education: Declared | null;
}): Promise<{ checks: DocCheck[] }> {
  const link = await openLink(input.token);
  const decl = await declarationFor(link);
  if (!decl?.consentAt) throw new Error("Please give your consent first.");
  const experience = input.noExperience
    ? []
    : input.experience.map((r) => ({
        employer: r.employer.trim().slice(0, 160),
        designation: r.designation.trim().slice(0, 160),
        from: r.from,
        to: r.to,
      }));
  if (!input.noExperience) {
    const problem = experienceProblem(experience);
    if (problem) throw new Error(problem);
  }
  let pay: PayDeclared | null = null;
  if (!input.noExperience) {
    if (!input.pay) throw new Error("Enter your current pay.");
    pay = {
      employer: input.pay.employer.trim().slice(0, 160),
      monthlyGross: Math.round(input.pay.monthlyGross),
      monthlyNet: Math.round(input.pay.monthlyNet),
      annualCtc: Math.round(input.pay.annualCtc),
    };
    const problem = payProblem(pay);
    if (problem) throw new Error(problem);
  }

  const education = await validateEducation(input.education);
  const [cand] = await db
    .select({ history: candidates.employmentHistory, cvEducation: candidates.education })
    .from(candidates)
    .where(and(eq(candidates.id, link.candidateId), eq(candidates.orgId, link.orgId)))
    .limit(1);
  const [form] = await db
    .select({
      currentFixed: compensationDetails.currentFixed,
      currentVariable: compensationDetails.currentVariable,
    })
    .from(compensationDetails)
    .where(
      and(
        eq(compensationDetails.orgId, link.orgId),
        eq(compensationDetails.applicationId, link.applicationId),
      ),
    )
    .orderBy(desc(compensationDetails.createdAt))
    .limit(1);
  const num = (v: string | null | undefined) => (v == null ? null : Number(v));
  const onCv =
    cand?.cvEducation && education.qualification
      ? lowerAgree(education.qualification, cand.cvEducation)
      : null;
  const checks: DocCheck[] = [
    ...(onCv === null
      ? []
      : [
          {
            key: "edu_cv",
            label: "Education on the CV",
            status: onCv ? ("pass" as const) : ("warn" as const),
            detail: onCv
              ? `The CV lists ${education.qualification}.`
              : `The CV does not clearly list ${education.qualification}.`,
          },
        ]),
    ...(experience.length
      ? checkExperience(experience, (cand?.history ?? null) as CvJob[] | null)
      : []),
    ...(pay
      ? checkPay(
          pay,
          form
            ? { currentFixed: num(form.currentFixed), currentVariable: num(form.currentVariable) }
            : null,
          experience,
        )
      : []),
  ];
  const now = new Date();
  await db
    .update(onboardingDeclarations)
    .set({
      experience,
      pay,
      education,
      checks,
      submittedAt: now,
      updatedAt: now,
      // Changed details are not what was signed: the candidate signs and submits again.
      attestedAt: null,
      attestationVersion: null,
      sentToHrAt: null,
    })
    .where(eq(onboardingDeclarations.id, decl.id));
  const { emitAgentEvent } = await import("../server/agents/events");
  await emitAgentEvent({
    orgId: link.orgId,
    type: "onboarding.details_submitted",
    subjectType: "application",
    subjectId: link.applicationId,
    actorUserId: null,
    payload: { warnings: checks.filter((c) => c.status !== "pass").length },
  });
  return { checks };
}

/** Public: file one upload against the link's application. */
export async function publicUpload(input: {
  token: string;
  docType: string;
  fileName: string;
  bytes: Uint8Array;
  declared?: Declared | null;
}): Promise<{ filed: number; duplicate: boolean; checks: DocCheck[] }> {
  const link = await openLink(input.token);
  if (!(await declarationFor(link))?.consentAt) throw new Error("Please give your consent first.");
  if (link.uploads >= MAX_LINK_UPLOADS)
    throw new Error(
      "This link has taken as many files as it can. Reply to the hiring team's email if something is still missing.",
    );
  if (!ALLOWED_EXT.test(input.fileName))
    throw new Error("Please upload a PDF, a photo (JPG, PNG, HEIC), a Word file or a ZIP.");
  if (input.docType === "photo" && !/\.(jpe?g|png)$/i.test(input.fileName))
    throw new Error("Upload your photo as a JPG or PNG.");
  if (input.docType === "photo" && input.bytes.byteLength > 5_000_000)
    throw new Error("The photo is too large (5 MB maximum).");
  const isArchive = /\.zip$/i.test(input.fileName);
  if (isArchive && (input.docType === "id_proof" || input.docType === "photo"))
    throw new Error("Upload this one as a single file, not a ZIP.");
  const limit = isArchive ? MAX_ARCHIVE_BYTES : MAX_FILE_BYTES;
  if (!input.bytes.byteLength) throw new Error("That file is empty.");
  if (input.bytes.byteLength > limit)
    throw new Error(`That file is too large (${Math.round(limit / 1_000_000)} MB maximum).`);

  const { DOC_TYPE_KEYS, expandUpload, guessDocType, storeOnboardingDocument } =
    await import("./onboarding.server");
  if (!DOC_TYPE_KEYS.includes(input.docType)) throw new Error("Unknown document type.");
  const declared = await checkDeclared(link.orgId, input.docType, input.declared ?? null);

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
  let checks: DocCheck[] = [];
  for (const m of members) {
    // A ZIP's members are filed by name, but never as an ID or photo: those need
    // the typed details and file format their own slots check.
    const guessed = members.length === 1 ? input.docType : guessDocType(m.fileName);
    const docType =
      guessed && guessed !== "id_proof" && guessed !== "photo" ? guessed : input.docType;
    const r = await storeOnboardingDocument({
      orgId: link.orgId,
      applicationId: link.applicationId,
      candidateId: link.candidateId,
      offerId: offer?.id ?? null,
      docType,
      fileName: m.fileName,
      bytes: m.bytes,
      source: "upload_link",
      declared,
    });
    if (r.duplicate) duplicate = true;
    else filed++;
    if (r.checks) checks = checks.concat(r.checks);
  }
  return {
    filed,
    duplicate,
    checks: checks.filter((c) => c.key !== "concern"),
  };
}

/**
 * The typed details an ID or certificate upload must carry, checked before any
 * file is stored: the ID type must be one the organisation's country accepts
 * and the number must fit its format.
 */
async function checkDeclared(
  orgId: string,
  docType: string,
  d: Declared | null,
): Promise<Declared | null> {
  const clean = (v: string | undefined, max: number) => v?.trim().slice(0, max) || undefined;
  if (docType === "id_proof") {
    const [org] = await db
      .select({ country: organizations.hqCountry })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    const { idTypesFor, idNumberProblem } = await import("./document-checks");
    const type = idTypesFor(org?.country).find((t) => t.key === d?.idType);
    if (!type) throw new Error("Choose which ID you are uploading.");
    const name = clean(d?.name, 200);
    if (!name || name.length < 2)
      throw new Error("Type your name exactly as it is printed on the ID.");
    const problem = idNumberProblem(type, d?.idNumber ?? "");
    if (problem) throw new Error(problem);
    return { idType: type.key, name, idNumber: d!.idNumber!.trim().slice(0, 40) };
  }
  return null;
}

/**
 * Public: the candidate sends what they have to HR. Needs consent, the
 * declaration and every before-release document; later files can still follow.
 */
export async function publicSubmit(token: string, attest: boolean): Promise<{ sentAt: string }> {
  if (!attest) throw new Error("Tick the declaration to submit.");
  const view = await publicUploadView(token);
  if (!view.canSubmit) {
    const missing = view.slots
      .filter((s) => s.required && !s.later && s.state !== "received" && s.state !== "accepted")
      .map((s) => s.label);
    throw new Error(
      !view.consent.given
        ? "Please give your consent first."
        : !view.details
          ? "Please save your education, experience and pay details first."
          : `Still needed before you submit: ${missing.join(", ")}.`,
    );
  }
  const link = await openLink(token);
  const [cand] = await db
    .select({ email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.id, link.candidateId), eq(candidates.orgId, link.orgId)))
    .limit(1);
  const now = new Date();
  await db
    .update(onboardingDeclarations)
    .set({
      sentToHrAt: now,
      attestedAt: now,
      attestationVersion: ATTESTATION_VERSION,
      updatedAt: now,
    })
    .where(
      and(
        eq(onboardingDeclarations.orgId, link.orgId),
        eq(onboardingDeclarations.applicationId, link.applicationId),
      ),
    );
  await writeAudit({
    actor: cand?.email ? `candidate:${cand.email}` : "candidate",
    orgId: link.orgId,
    action: "onboarding.submitted",
    entityType: "application",
    entityId: link.applicationId,
    detail: { attestation: ATTESTATION_VERSION },
  });
  const { emitAgentEvent } = await import("../server/agents/events");
  await emitAgentEvent({
    orgId: link.orgId,
    type: "onboarding.submitted",
    subjectType: "application",
    subjectId: link.applicationId,
    actorUserId: null,
    payload: {},
  });
  return { sentAt: now.toISOString() };
}

/** The highest education as declared on the page (Workday-style choices). */
export async function validateEducation(d: Declared | null): Promise<Declared> {
  const clean = (v: string | undefined, max: number) => v?.trim().slice(0, max) || undefined;
  const { EDUCATION_LEVELS, FIELDS_OF_STUDY, STUDY_MODES } = await import("./document-checks");
  const level = EDUCATION_LEVELS.find((l) => l.key === d?.level);
  if (!level) throw new Error("Choose your highest level of education.");
  const degree = clean(d?.degree, 80);
  if (!degree) throw new Error("Choose your degree.");
  if (!level.degrees.includes(degree) && level.degrees.includes("Other") === false)
    throw new Error("Choose a degree from the list.");
  const field = clean(d?.field, 80);
  const institution = clean(d?.institution, 160);
  const university = clean(d?.university, 160);
  const year = clean(d?.year, 4);
  const startYear = clean(d?.startYear, 4);
  const mode = clean(d?.mode, 30);
  const grade = clean(d?.grade, 20);
  if (!institution) throw new Error("Enter the institution you studied at.");
  if (!year || !/^(19|20)\d{2}$/.test(year)) throw new Error("Choose the year you completed it.");
  if (startYear && (!/^(19|20)\d{2}$/.test(startYear) || startYear > year))
    throw new Error("The start year must be before the completion year.");
  if (field && !FIELDS_OF_STUDY.includes(field) && field.length < 2)
    throw new Error("Choose your field of study.");
  if (mode && !STUDY_MODES.includes(mode)) throw new Error("Choose how you studied.");
  return {
    level: level.key,
    degree,
    field,
    institution,
    university,
    year,
    startYear,
    mode,
    grade,
    // What the certificate check compares: "B.Tech Computer Science".
    qualification: [degree, field].filter(Boolean).join(" "),
  };
}
