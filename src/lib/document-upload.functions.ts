/**
 * Document upload links: the candidate's public page (behind a private token)
 * and the TA / HR controls on the pre-onboarding dialog. The rules live in
 * src/lib/document-upload.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireOrg } from "./auth.middleware";
import type { Declared } from "./document-checks";
import { requireCapability } from "./capabilities.server";

const Token = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });

/* ------------------------------------------------------------ candidate (public) */

export const getUploadPage = createServerFn({ method: "GET" })
  .validator((d: unknown) => Token.parse(d))
  .handler(async ({ data }) => {
    const { publicUploadView } = await import("./document-upload.server");
    return publicUploadView(data.token);
  });

export const uploadWithLink = createServerFn({ method: "POST" })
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
