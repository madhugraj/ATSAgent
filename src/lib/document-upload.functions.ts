/**
 * Document upload links: the candidate's public page (behind a private token)
 * and the TA / HR controls on the pre-onboarding dialog. The rules live in
 * src/lib/document-upload.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireOrg, linkScope } from "./auth.middleware";
import type { Declared } from "./document-checks";
import { requireCapability } from "./capabilities.server";

const Token = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });

/* ------------------------------------------------------------ candidate (public) */

export const getUploadPage = createServerFn({ method: "GET" })
  .middleware([linkScope("upload")])
  .validator((d: unknown) => Token.parse(d))
  .handler(async ({ data }) => {
    const { publicUploadView } = await import("./document-upload.server");
    return publicUploadView(data.token);
  });

export const uploadWithLink = createServerFn({ method: "POST" })
  .middleware([linkScope("upload")])
  .validator((d: unknown) =>
    Token.extend({
      docType: z.string().min(2).max(60),
      declared: z
        .object({
          idType: z.string().max(40).optional(),
          name: z.string().max(200).optional(),
          idNumber: z.string().max(40).optional(),
          qualification: z.string().max(120).optional(),
          institution: z.string().max(160).optional(),
          year: z.string().max(4).optional(),
          level: z.string().max(40).optional(),
          degree: z.string().max(80).optional(),
          field: z.string().max(80).optional(),
          university: z.string().max(160).optional(),
          startYear: z.string().max(4).optional(),
          mode: z.string().max(30).optional(),
          grade: z.string().max(20).optional(),
        })
        .nullish(),
      fileName: z.string().min(1).max(300),
      // 40 MB decoded at most (a zip of proofs); the server checks the real limit per type.
      base64: z
        .string()
        .min(16)
        .refine((v) => v.length * 0.75 <= 40_000_000, "That file is too large."),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const { publicUpload } = await import("./document-upload.server");
    return publicUpload({
      token: data.token,
      docType: data.docType,
      fileName: data.fileName,
      declared: (data.declared ?? null) as Declared | null,
      bytes: new Uint8Array(Buffer.from(data.base64, "base64")),
    });
  });

export const consentWithLink = createServerFn({ method: "POST" })
  .middleware([linkScope("upload")])
  .validator((d: unknown) => Token.extend({ agree: z.literal(true) }).parse(d))
  .handler(async ({ data }) => {
    const { publicConsent } = await import("./document-upload.server");
    return publicConsent(data.token);
  });

const Month = z.string().regex(/^\d{4}-\d{2}$/);
export const declareWithLink = createServerFn({ method: "POST" })
  .middleware([linkScope("upload")])
  .validator((d: unknown) =>
    Token.extend({
      noExperience: z.boolean().default(false),
      experience: z
        .array(
          z.object({
            employer: z.string().max(160),
            designation: z.string().max(160),
            from: Month,
            to: Month.nullable(),
          }),
        )
        .max(20)
        .default([]),
      pay: z
        .object({
          employer: z.string().max(160),
          monthlyGross: z.number().nonnegative().max(1e10),
          monthlyNet: z.number().nonnegative().max(1e10),
          annualCtc: z.number().nonnegative().max(1e11),
        })
        .nullable()
        .default(null),
      education: z
        .object({
          level: z.string().max(40).optional(),
          degree: z.string().max(80).optional(),
          field: z.string().max(80).optional(),
          institution: z.string().max(160).optional(),
          university: z.string().max(160).optional(),
          startYear: z.string().max(4).optional(),
          year: z.string().max(4).optional(),
          mode: z.string().max(30).optional(),
          grade: z.string().max(20).optional(),
        })
        .nullable()
        .default(null),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const { publicDeclare } = await import("./document-upload.server");
    return publicDeclare({ ...data, education: data.education as Declared | null });
  });

export const submitWithLink = createServerFn({ method: "POST" })
  .middleware([linkScope("upload")])
  .validator((d: unknown) => Token.extend({ attest: z.literal(true) }).parse(d))
  .handler(async ({ data }) => {
    const { publicSubmit } = await import("./document-upload.server");
    return publicSubmit(data.token, data.attest);
  });

/* ------------------------------------------------------------ TA / HR */

const AppId = z.object({ applicationId: z.string().uuid() });

export const getUploadLinkStatus = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) => AppId.parse(d))
  .handler(async ({ data, context }) => {
    const { uploadLinkStatus } = await import("./document-upload.server");
    const s = await uploadLinkStatus(context.orgId, data.applicationId);
    return s
      ? {
          live: s.live,
          expiresAt: s.expiresAt.toISOString(),
          uploads: s.uploads,
          lastUploadAt: s.lastUploadAt?.toISOString() ?? null,
        }
      : null;
  });

/** A fresh link for TA to share by hand (revokes the previous one). */
export const createUploadLink = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) =>
    AppId.extend({ docTypes: z.array(z.string().min(2).max(60)).max(12).default([]) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { issueUploadLink } = await import("./document-upload.server");
    const { DOC_TYPE_KEYS } = await import("./onboarding.server");
    const r = await issueUploadLink({
      orgId: context.orgId,
      applicationId: data.applicationId,
      docTypes: data.docTypes.filter((t) => DOC_TYPE_KEYS.includes(t)),
      actor: context.memberEmail,
      actorUserId: context.userId,
    });
    return { url: r.url, expiresAt: r.expiresAt.toISOString() };
  });

export const revokeUploadLink = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) => AppId.parse(d))
  .handler(async ({ data, context }) => {
    const { revokeUploadLinks } = await import("./document-upload.server");
    return revokeUploadLinks({
      orgId: context.orgId,
      applicationId: data.applicationId,
      actor: context.memberEmail,
      actorUserId: context.userId,
    });
  });

/** The candidate's consent and declared experience and pay, with their checks. */
export const getDeclaration = createServerFn({ method: "POST" })
  .middleware([requireOrg, requireCapability("recruiting.offers")])
  .validator((d: unknown) => AppId.parse(d))
  .handler(async ({ data, context }) => {
    const { db } = await import("../server/db");
    const { onboardingDeclarations } = await import("@db/schema");
    const { and, eq } = await import("drizzle-orm");
    const [row] = await db
      .select()
      .from(onboardingDeclarations)
      .where(
        and(
          eq(onboardingDeclarations.orgId, context.orgId),
          eq(onboardingDeclarations.applicationId, data.applicationId),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      consentAt: row.consentAt?.toISOString() ?? null,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      attestedAt: row.attestedAt?.toISOString() ?? null,
      sentToHrAt: row.sentToHrAt?.toISOString() ?? null,
      education: (row.education ?? null) as {
        qualification?: string;
        institution?: string;
        university?: string;
        year?: string;
        mode?: string;
        grade?: string;
      } | null,
      experience: (row.experience ?? []) as {
        employer: string;
        designation: string;
        from: string;
        to: string | null;
      }[],
      pay: (row.pay ?? null) as {
        employer: string;
        monthlyGross: number;
        monthlyNet: number;
        annualCtc: number;
      } | null,
      checks: (row.checks ?? []) as { label: string; status: string; detail: string }[],
    };
  });
