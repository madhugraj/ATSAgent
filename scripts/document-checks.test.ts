/**
 * Pre-onboarding document checks: typed details vs the document vs our records.
 * Run: bun test scripts/document-checks.test.ts
 */
import { describe, expect, test } from "bun:test";

import {
  checkDocument,
  compareNames,
  idNumberProblem,
  idTypesFor,
  maskId,
  payslipCoverage,
  payslipMonths,
} from "../src/lib/document-checks";

const status = (checks: { key: string; status: string }[], key: string) =>
  checks.find((c) => c.key === key)?.status;

describe("ID types follow the organisation's country", () => {
  test("India lists PAN and Aadhaar; elsewhere falls back to passport and national ID", () => {
    expect(idTypesFor("India").map((t) => t.key)).toContain("pan");
    expect(idTypesFor("IN").map((t) => t.key)).toContain("aadhaar");
    expect(idTypesFor("UAE").map((t) => t.key)).toContain("emirates_id");
    expect(idTypesFor("Germany").map((t) => t.key)).toEqual([
      "passport",
      "national_id",
      "driving_licence",
    ]);
    expect(idTypesFor(null).map((t) => t.key)).toContain("passport");
  });

  test("number formats", () => {
    const [pan, aadhaar] = idTypesFor("India");
    expect(idNumberProblem(pan!, "abcde 1234 f")).toBeNull();
    expect(idNumberProblem(pan!, "12345")).toMatch(/PAN/);
    expect(idNumberProblem(aadhaar!, "2345 6789 0123")).toBeNull();
    expect(idNumberProblem(aadhaar!, "1234 5678 9012")).toMatch(/Aadhaar/);
    expect(idNumberProblem(pan!, "")).toMatch(/Enter/);
  });

  test("only the last four of a typed number are kept", () => {
    expect(maskId("ABCDE1234F")).toBe("••••••234F");
    expect(maskId("2345 6789 0123")).toBe("••••••••0123");
  });
});

describe("names", () => {
  test("initials, order and titles", () => {
    expect(compareNames("Ravi Kumar", "RAVI KUMAR")).toBe("match");
    expect(compareNames("R. Kumar", "Ravi Kumar")).toBe("match");
    expect(compareNames("Kumar Ravi", "Mr. Ravi Kumar")).toBe("match");
    expect(compareNames("Ravi Kumar", "Ravi Kumar Subramanian")).toBe("partial");
    expect(compareNames("Ravi", "Ravi Kumar")).toBe("mismatch");
    expect(compareNames("Anita Shah", "Ravi Kumar")).toBe("mismatch");
    expect(compareNames("", "Ravi Kumar")).toBe("unknown");
    expect(compareNames("MADHUMATHI RAJESH", "Madhu Mathi Rajesh")).toBe("match");
    expect(compareNames("Rajesh Madhu Mathi", "Madhu Mathi Rajesh")).toBe("match");
  });
});

describe("government ID", () => {
  const base = {
    docType: "id_proof",
    candidateName: "Ravi Kumar",
    country: "India",
  };

  test("a PAN that matches what was typed and our records passes", () => {
    const c = checkDocument({
      ...base,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
      reading: { document_kind: "PAN card", holder_name: "RAVI KUMAR", id_number: "ABCDE1234F" },
    });
    expect(c.every((x) => x.status === "pass")).toBe(true);
  });

  test("a random file in the ID slot fails as the wrong kind", () => {
    const c = checkDocument({
      ...base,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
      reading: { document_kind: "restaurant bill", holder_name: null, id_number: null },
    });
    expect(status(c, "kind")).toBe("fail");
  });

  test("someone else's ID, or a mistyped number, fails", () => {
    const c = checkDocument({
      ...base,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
      reading: { document_kind: "PAN card", holder_name: "Anita Shah", id_number: "ZZZZZ9999Z" },
    });
    expect(status(c, "name_typed")).toBe("fail");
    expect(status(c, "number")).toBe("fail");
  });

  test("the typed name is also checked against our records", () => {
    const c = checkDocument({
      ...base,
      declared: { idType: "pan", name: "Anita Shah", idNumber: "ABCDE1234F" },
      reading: { document_kind: "PAN card", holder_name: "Anita Shah", id_number: "ABCDE1234F" },
    });
    expect(status(c, "name_typed")).toBe("pass");
    expect(status(c, "name_record")).toBe("fail");
  });

  test("a masked Aadhaar is compared on its last four", () => {
    const ok = checkDocument({
      ...base,
      declared: { idType: "aadhaar", name: "Ravi Kumar", idNumber: "2345 6789 0123" },
      reading: { document_kind: "Aadhaar", holder_name: "Ravi Kumar", id_number: "XXXX XXXX 0123" },
    });
    expect(status(ok, "number")).toBe("pass");
    const bad = checkDocument({
      ...base,
      declared: { idType: "aadhaar", name: "Ravi Kumar", idNumber: "2345 6789 0123" },
      reading: { document_kind: "Aadhaar", holder_name: "Ravi Kumar", id_number: "XXXX XXXX 9999" },
    });
    expect(status(bad, "number")).toBe("fail");
  });

  test("an unread file waits for HR instead of failing", () => {
    const c = checkDocument({
      ...base,
      declared: { idType: "pan", name: "Ravi Kumar", idNumber: "ABCDE1234F" },
      reading: null,
    });
    expect(status(c, "read")).toBe("warn");
    expect(status(c, "name_record")).toBe("pass");
  });
});

describe("payslips", () => {
  const today = new Date("2026-12-12T00:00:00Z");

  test("a merged PDF of three months covers the window ending last month", () => {
    const months = payslipMonths({
      document_kind: "payslip",
      parts: [{ period_iso: "2026-09" }, { period_iso: "2026-10" }, { period_iso: "2026-11" }],
    });
    expect(months).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(payslipCoverage(months, today).ok).toBe(true);
  });

  test("old payslips are not the last three months", () => {
    const c = payslipCoverage(["2026-03", "2026-04", "2026-05"], today);
    expect(c.ok).toBe(false);
    expect(c.missing).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  test("a gap shows the missing month", () => {
    const c = payslipCoverage(["2026-09", "2026-11"], today);
    expect(c.missing).toEqual(["2026-10"]);
  });

  test("this month's slip moves the window forward", () => {
    expect(payslipCoverage(["2026-10", "2026-11", "2026-12"], today).ok).toBe(true);
  });

  test("a non-payslip or someone else's payslip fails", () => {
    const c = checkDocument({
      docType: "payslip",
      declared: null,
      candidateName: "Ravi Kumar",
      reading: { document_kind: "bank statement", holder_name: "Anita Shah" },
    });
    expect(status(c, "kind")).toBe("fail");
    expect(status(c, "name_record")).toBe("fail");
  });
});

describe("education certificate", () => {
  test("typed details are compared with the certificate and the CV", () => {
    const c = checkDocument({
      docType: "education_certificate",
      declared: { qualification: "B.Tech", institution: "Anna University", year: "2018" },
      candidateName: "Ravi Kumar",
      candidateEducation: "B.Tech Computer Science, Anna University (2018)",
      reading: {
        document_kind: "degree certificate",
        holder_name: "Ravi Kumar",
        qualification: "B.Tech Computer Science",
        institution: "Anna University",
        issue_date: "2018-06-30",
      },
    });
    expect(status(c, "kind")).toBe("pass");
    expect(status(c, "name_record")).toBe("pass");
    expect(status(c, "institution")).toBe("pass");
    expect(status(c, "year")).toBe("pass");
    expect(status(c, "cv")).toBe("pass");
  });

  test("a different institution fails; a payslip in the slot fails", () => {
    const c = checkDocument({
      docType: "education_certificate",
      declared: { qualification: "B.Tech", institution: "Anna University", year: "2018" },
      candidateName: "Ravi Kumar",
      reading: {
        document_kind: "degree certificate",
        holder_name: "Ravi Kumar",
        institution: "Some Other College",
      },
    });
    expect(status(c, "institution")).toBe("fail");
    const wrong = checkDocument({
      docType: "education_certificate",
      declared: null,
      candidateName: "Ravi Kumar",
      reading: { document_kind: "payslip", holder_name: "Ravi Kumar" },
    });
    expect(status(wrong, "kind")).toBe("fail");
  });
});
