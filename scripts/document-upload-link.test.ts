/**
 * Document upload links e2e: a link files the candidate's upload against their
 * own application (never guessed from a mail address or file name), shows only
 * the checklist, refuses bad files, closes on re-issue, revoke and expiry, and
 * keeps one organisation's link away from another's application.
 *
 * Run: DATABASE_URL=postgres://…/atsagent_test bun --env-file=.env.local test scripts/document-upload-link.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";

process.env["LOCAL_STORAGE_DIR"] ??= mkdtempSync(path.join(tmpdir(), "atsiq-doclink-"));

const { db } = await import("../src/server/db");
const {
  applications,
  auditLog,
  candidates,
  documentUploadLinks,
  onboardingDocuments,
  organizations,
  requisitions,
} = await import("../drizzle/schema");
const {
  issueUploadLink,
  revokeUploadLinks,
  publicUploadView,
  publicUpload,
  publicConsent,
  publicDeclare,
  publicSubmit,
  hashToken,
} = await import("../src/lib/document-upload.server");
const { readinessFor } = await import("../src/lib/onboarding.server");

const stamp = Date.now();
let orgId: string;
let otherOrg: string;
let appId: string;
let otherApp: string;

const pdf = new TextEncoder().encode("%PDF-1.4\nPAN card scan for Ravi Kumar\n%%EOF");
const tokenOf = (url: string) => url.split("/documents/")[1]!;

async function mkApp(org: string, name: string) {
  const [r] = await db
    .insert(requisitions)
    .values({
      orgId: org,
      code: `REQ-DL-${name}-${stamp}`,
      title: "Platform Lead",
      status: "approved",
    } as never)
    .returning({ id: requisitions.id });
  const [c] = await db
    .insert(candidates)
    .values({ orgId: org, fullName: `${name} Kumar`, email: `${name}-${stamp}@cand.local` })
    .returning({ id: candidates.id });
  const [a] = await db
    .insert(applications)
    .values({ orgId: org, requisitionId: r!.id, candidateId: c!.id, stage: "offer" } as never)
    .returning({ id: applications.id });
  return a!.id;
}

beforeAll(async () => {
  const mkOrg = async (slug: string) =>
    (
      await db
        .insert(organizations)
        .values({ name: slug, slug, status: "active", hqCountry: "India" })
        .returning({ id: organizations.id })
    )[0]!.id;
  orgId = await mkOrg(`doclink-${stamp}`);
  otherOrg = await mkOrg(`doclink-other-${stamp}`);
  appId = await mkApp(orgId, "ravi");
  otherApp = await mkApp(otherOrg, "anu");
  for (const [o, a] of [
    [orgId, appId],
    [otherOrg, otherApp],
  ] as const) {
    const { url } = await issueUploadLink({
      orgId: o,
      applicationId: a,
      docTypes: [],
      actor: "ta",
    });
    await publicConsent(tokenOf(url));
  }
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(organizations).where(eq(organizations.id, otherOrg));
});

describe("consent and declaration", () => {
  test("nothing is uploaded or declared before consent; consent is audited", async () => {
    const consentApp = await mkApp(orgId, "meena");
    const token = tokenOf(
      (await issueUploadLink({ orgId, applicationId: consentApp, docTypes: [], actor: "ta" })).url,
    );
    expect((await publicUploadView(token)).consent.given).toBe(false);
    await expect(
      publicUpload({ token, docType: "payslip", fileName: "slip.pdf", bytes: pdf }),
    ).rejects.toThrow(/consent/);
    await expect(
      publicDeclare({ token, experience: [], noExperience: true, pay: null, education: null }),
    ).rejects.toThrow(/consent/);

    await publicConsent(token);
    expect((await publicUploadView(token)).consent.given).toBe(true);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, "onboarding.consent_given")));
    expect(audits.length).toBeGreaterThan(0);

    // Release is blocked on details until they are declared.
    expect((await readinessFor(orgId, consentApp)).missing).toContain("details");
    // Education is part of the declaration.
    await expect(
      publicDeclare({ token, experience: [], noExperience: true, pay: null, education: null }),
    ).rejects.toThrow(/level of education/);
    await expect(
      publicDeclare({
        token,
        experience: [],
        noExperience: true,
        pay: null,
        education: {
          level: "bachelor",
          degree: "B.Tech",
          institution: "CEG",
          year: "2016",
          startYear: "2018",
        },
      }),
    ).rejects.toThrow(/start year/);
    const r = await publicDeclare({
      token,
      education: {
        level: "bachelor",
        degree: "B.Tech",
        field: "Computer Science",
        institution: "College of Engineering, Guindy",
        university: "Anna University",
        startYear: "2012",
        year: "2016",
        mode: "Full-time",
      },
      noExperience: false,
      experience: [{ employer: "Zoho", designation: "Engineer", from: "2021-04", to: null }],
      pay: { employer: "Zoho", monthlyGross: 150000, monthlyNet: 120000, annualCtc: 2000000 },
    });
    expect(Array.isArray(r.checks)).toBe(true);
    const ready = await readinessFor(orgId, consentApp);
    expect(ready.missing).not.toContain("consent");
    expect(ready.missing).not.toContain("details");
    // Letters and payslips are due after acceptance, not before release.
    expect(ready.missing).not.toContain("payslip");
    expect(ready.dueAfterAcceptance).toContain("payslip");
    expect(ready.missing).toContain("id_proof");
    expect(ready.missing).toContain("photo");
    expect(ready.missing).toContain("declaration");
    // The education certificate proves the declaration after acceptance.
    expect(ready.dueAfterAcceptance).toContain("education_certificate");

    const view = await publicUploadView(token);
    expect(view.details?.pay?.monthlyGross).toBe(150000);
    expect(view.details?.education?.qualification).toBe("B.Tech Computer Science");
    expect(view.slots.find((s) => s.key === "payslip")?.later).toBe(true);

    await expect(
      publicDeclare({
        token,
        education: {
          level: "bachelor",
          degree: "B.Tech",
          field: "Computer Science",
          institution: "College of Engineering, Guindy",
          university: "Anna University",
          startYear: "2012",
          year: "2016",
          mode: "Full-time",
        },
        noExperience: false,
        experience: [{ employer: "Zoho", designation: "Engineer", from: "2021-04", to: null }],
        pay: { employer: "Zoho", monthlyGross: 100, monthlyNet: 200, annualCtc: 2000 },
      }),
    ).rejects.toThrow(/Take-home/);

    // Submit needs the ID and photo first, and the signed declaration.
    await expect(publicSubmit(token, true)).rejects.toThrow(/Still needed/);
    await publicUpload({
      token,
      docType: "id_proof",
      fileName: "pan.pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\npan\n%%EOF"),
      declared: { idType: "pan", name: "Meena Kumar", idNumber: "ABCDE1234F" },
    });
    await expect(
      publicUpload({ token, docType: "photo", fileName: "me.pdf", bytes: pdf }),
    ).rejects.toThrow(/JPG or PNG/);
    await publicUpload({
      token,
      docType: "photo",
      fileName: "me.jpg",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]),
    });
    await expect(publicSubmit(token, false)).rejects.toThrow(/declaration/);
    const sent = await publicSubmit(token, true);
    expect(sent.sentAt).toBeTruthy();
    const after = await readinessFor(orgId, consentApp);
    expect(after.missing).not.toContain("declaration");
    expect((await publicUploadView(token)).sentToHrAt).toBe(sent.sentAt);
    const [signed] = await db
      .select({ actor: auditLog.actor })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, "onboarding.submitted")));
    expect(signed?.actor).toMatch(/^candidate:.+@/);

    // Changing the details after signing undoes the signature: sign and submit again.
    await publicDeclare({
      token,
      education: {
        level: "bachelor",
        degree: "B.Tech",
        field: "Computer Science",
        institution: "College of Engineering, Guindy",
        year: "2016",
      },
      noExperience: false,
      experience: [{ employer: "Zoho", designation: "Engineer", from: "2021-04", to: null }],
      pay: { employer: "Zoho", monthlyGross: 250000, monthlyNet: 200000, annualCtc: 3200000 },
    });
    expect((await readinessFor(orgId, consentApp)).missing).toContain("declaration");
    expect((await publicUploadView(token)).sentToHrAt).toBeNull();

    // A verified photo counts only as a JPG or PNG, the kinds the letter can print.
    const [cand] = await db
      .select({ id: applications.candidateId })
      .from(applications)
      .where(eq(applications.id, consentApp));
    const photoRow = (fileName: string) => ({
      orgId,
      applicationId: consentApp,
      candidateId: cand!.id,
      docType: "photo",
      fileName,
      status: "verified",
    });
    await db.insert(onboardingDocuments).values(photoRow("me.heic") as never);
    expect((await readinessFor(orgId, consentApp)).missing).toContain("photo");
    await db.insert(onboardingDocuments).values(photoRow("me2.png") as never);
    expect((await readinessFor(orgId, consentApp)).missing).not.toContain("photo");
  });
});

describe("document upload link", () => {
  test("only the token's hash is stored, and issuing is audited", async () => {
    const { url } = await issueUploadLink({
      orgId,
      applicationId: appId,
      docTypes: ["id_proof"],
      actor: "ta@org.local",
    });
    const token = tokenOf(url);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    const rows = await db
      .select()
      .from(documentUploadLinks)
      .where(eq(documentUploadLinks.applicationId, appId));
    const live = rows.filter((r) => !r.revokedAt);
    expect(live).toHaveLength(1);
    expect(live[0]!.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, "document_upload_link.issued")));
    expect(audits.length).toBeGreaterThan(0);
  });

  test("the page lists the checklist; an upload is filed to that application", async () => {
    const { url } = await issueUploadLink({
      orgId,
      applicationId: appId,
      docTypes: ["id_proof"],
      actor: "ta@org.local",
    });
    const token = tokenOf(url);
    const view = await publicUploadView(token);
    expect(view.jobTitle).toBe("Platform Lead");
    expect(view.candidateFirstName).toBe("ravi");
    const id = view.slots.find((s) => s.key === "id_proof");
    expect(id?.state).toBe("missing");
    expect(id?.required).toBe(true);

    // The file name says nothing; the slot decides the type.
    const r = await publicUpload({
      token,
      docType: "id_proof",
      fileName: "scan001.pdf",
      bytes: pdf,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
    });
    expect(r.filed).toBe(1);
    const docs = await db
      .select()
      .from(onboardingDocuments)
      .where(eq(onboardingDocuments.applicationId, appId));
    expect(docs).toHaveLength(1);
    expect(docs[0]!.orgId).toBe(orgId);
    expect(docs[0]!.docType).toBe("id_proof");
    expect(docs[0]!.source).toBe("upload_link");
    expect(docs[0]!.filePath?.startsWith(`${orgId}/onboarding/`)).toBe(true);

    const after = await publicUploadView(token);
    expect(after.slots.find((s) => s.key === "id_proof")?.state).toBe("received");
    // Nothing the agent read comes back to the page.
    expect(JSON.stringify(after)).not.toContain("extracted");

    // The same file again is not filed twice.
    const again = await publicUpload({
      token,
      docType: "id_proof",
      fileName: "pan.pdf",
      bytes: pdf,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
    });
    expect(again.duplicate).toBe(true);
  });

  test("an ID or certificate upload must carry its typed details", async () => {
    const { url } = await issueUploadLink({
      orgId,
      applicationId: appId,
      docTypes: [],
      actor: "ta",
    });
    const token = tokenOf(url);
    await expect(
      publicUpload({ token, docType: "id_proof", fileName: "id.pdf", bytes: pdf }),
    ).rejects.toThrow(/Choose which ID/);
    await expect(
      publicUpload({
        token,
        docType: "id_proof",
        fileName: "id.pdf",
        bytes: pdf,
        declared: { idType: "pan", name: "Ravi Kumar", idNumber: "12345" },
      }),
    ).rejects.toThrow(/PAN/);
    // A certificate needs no typed details: it is checked against the declared education.
    const edu = await publicUpload({
      token,
      docType: "education_certificate",
      fileName: "degree.pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\nB.Tech degree\n%%EOF"),
    });
    expect(edu.filed).toBe(1);

    const ok = await publicUpload({
      token,
      docType: "id_proof",
      fileName: "pan-card.pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\nPAN ABCDE1234F RAVI KUMAR\n%%EOF"),
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "abcde 1234 f" },
    });
    expect(ok.filed).toBe(1);
    const [row] = await db
      .select()
      .from(onboardingDocuments)
      .where(eq(onboardingDocuments.fileName, "pan-card.pdf"));
    // The full typed number is never stored.
    expect(JSON.stringify(row!.declared)).not.toContain("ABCDE1234F");
    expect((row!.declared as { idMasked: string }).idMasked).toBe("••••••234F");
    expect((row!.checks as { key: string }[]).length).toBeGreaterThan(0);
  });

  test("bad files are refused", async () => {
    const { url } = await issueUploadLink({
      orgId,
      applicationId: appId,
      docTypes: [],
      actor: "ta",
    });
    const token = tokenOf(url);
    await expect(
      publicUpload({ token, docType: "id_proof", fileName: "run.exe", bytes: pdf }),
    ).rejects.toThrow(/PDF/);
    await expect(
      publicUpload({ token, docType: "id_proof", fileName: "x.pdf", bytes: new Uint8Array() }),
    ).rejects.toThrow(/empty/);
    await expect(
      publicUpload({ token, docType: "made_up", fileName: "x.pdf", bytes: pdf }),
    ).rejects.toThrow(/Unknown/);
    // An ID or photo is one file with its own checks, never a ZIP.
    await expect(
      publicUpload({ token, docType: "id_proof", fileName: "ids.zip", bytes: pdf }),
    ).rejects.toThrow(/single file/);
  });

  test("a new link closes the old one; revoke and expiry close it too", async () => {
    const first = tokenOf(
      (await issueUploadLink({ orgId, applicationId: appId, docTypes: [], actor: "ta" })).url,
    );
    const second = tokenOf(
      (await issueUploadLink({ orgId, applicationId: appId, docTypes: [], actor: "ta" })).url,
    );
    await expect(publicUploadView(first)).rejects.toThrow(/closed/);
    expect((await publicUploadView(second)).jobTitle).toBe("Platform Lead");

    expect((await revokeUploadLinks({ orgId, applicationId: appId, actor: "ta" })).revoked).toBe(1);
    await expect(publicUploadView(second)).rejects.toThrow(/closed/);

    const third = tokenOf(
      (await issueUploadLink({ orgId, applicationId: appId, docTypes: [], actor: "ta" })).url,
    );
    await db
      .update(documentUploadLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(documentUploadLinks.tokenHash, hashToken(third)));
    await expect(
      publicUpload({ token: third, docType: "id_proof", fileName: "x.pdf", bytes: pdf }),
    ).rejects.toThrow(/closed/);
  });

  test("an organisation cannot issue a link for another organisation's application", async () => {
    await expect(
      issueUploadLink({ orgId, applicationId: otherApp, docTypes: [], actor: "ta" }),
    ).rejects.toThrow(/not found/);
    // Revoking across organisations touches nothing.
    const { url } = await issueUploadLink({
      orgId: otherOrg,
      applicationId: otherApp,
      docTypes: [],
      actor: "ta",
    });
    expect((await revokeUploadLinks({ orgId, applicationId: otherApp, actor: "ta" })).revoked).toBe(
      0,
    );
    expect((await publicUploadView(tokenOf(url))).orgName).toContain("doclink-other");
  });

  test("an unknown token shows nothing", async () => {
    await expect(publicUploadView("a".repeat(64))).rejects.toThrow(/closed/);
  });
});
