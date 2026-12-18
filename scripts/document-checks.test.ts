/**
 * Pre-onboarding document checks: typed details vs the document vs our records.
 * Run: bun test scripts/document-checks.test.ts
 */
import { describe, expect, test } from "bun:test";

import {
  checkAgainstDeclaration,
  checkDocument,
  checkExperience,
  checkPay,
  experienceProblem,
  payProblem,
  sameEmployer,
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

describe("declared experience and pay", () => {
  const today = new Date("2026-12-12T00:00:00Z");
  const jobs = [
    { employer: "Infosys Ltd", designation: "Engineer", from: "2018-07", to: "2021-03" },
    { employer: "Zoho Corporation", designation: "Senior Engineer", from: "2021-04", to: null },
  ];

  test("employer names agree across suffixes", () => {
    expect(sameEmployer("Infosys Ltd", "Infosys Limited")).toBe(true);
    expect(sameEmployer("Zoho Corporation Pvt Ltd", "Zoho")).toBe(true);
    expect(sameEmployer("Infosys", "Wipro")).toBe(false);
  });

  test("rows must be complete and sensible", () => {
    expect(experienceProblem(jobs, today)).toBeNull();
    expect(experienceProblem([], today)).toMatch(/at least one/);
    expect(
      experienceProblem(
        [{ employer: "A", designation: "B", from: "2022-05", to: "2021-01" }],
        today,
      ),
    ).toMatch(/before joining/);
    expect(
      experienceProblem(
        jobs.map((j) => ({ ...j, to: null })),
        today,
      ),
    ).toMatch(/Only one/);
  });

  test("declared jobs are compared with the CV", () => {
    const cv = [
      { company: "Infosys Limited", title: "Engineer", start: "2018-07", end: "2021-03" },
      { company: "Zoho", title: "Senior Engineer", start: "2021-09", end: "present" },
      { company: "TCS", title: "Intern", start: "2017-01", end: "2017-06" },
    ];
    const c = checkExperience(jobs, cv, today);
    expect(c.find((x) => x.label === "Infosys Ltd dates")?.status).toBe("pass");
    // Zoho start differs by five months.
    expect(c.find((x) => x.label === "Zoho Corporation dates")?.status).toBe("warn");
    // TCS on the CV but not declared.
    expect(c.some((x) => x.key === "exp_missing" && x.detail.includes("TCS"))).toBe(true);
  });

  test("a job not on the CV, overlaps and gaps are pointed out", () => {
    const c = checkExperience(
      [
        { employer: "Acme", designation: "Dev", from: "2015-01", to: "2016-01" },
        { employer: "Beta", designation: "Dev", from: "2017-06", to: "2019-01" },
        { employer: "Gamma", designation: "Dev", from: "2018-06", to: null },
      ],
      [{ company: "Acme", title: "Dev", start: "2015-01", end: "2016-01" }],
      today,
    );
    expect(c.some((x) => x.key === "exp_not_on_cv" && x.detail.includes("Beta"))).toBe(true);
    expect(c.some((x) => x.key === "exp_gap")).toBe(true);
    expect(c.some((x) => x.key === "exp_overlap")).toBe(true);
  });

  test("pay figures must be consistent and are compared with the pay form", () => {
    const pay = { employer: "Zoho", monthlyGross: 150000, monthlyNet: 120000, annualCtc: 2000000 };
    expect(payProblem(pay)).toBeNull();
    expect(payProblem({ ...pay, monthlyNet: 200000 })).toMatch(/Take-home/);
    expect(payProblem({ ...pay, annualCtc: 1000000 })).toMatch(/check the figures/);
    const agree = checkPay(pay, { currentFixed: 1800000, currentVariable: 200000 }, jobs);
    expect(agree.find((x) => x.key === "pay_form")?.status).toBe("pass");
    const off = checkPay(pay, { currentFixed: 1400000, currentVariable: 100000 }, jobs);
    expect(off.find((x) => x.key === "pay_form")?.status).toBe("warn");
  });

  test("documents arriving after acceptance are compared with the declaration", () => {
    const pay = { employer: "Zoho", monthlyGross: 150000, monthlyNet: 120000, annualCtc: 2000000 };
    const slip = checkAgainstDeclaration({
      docType: "payslip",
      reading: {
        document_kind: "payslip",
        employer: "Zoho Corporation",
        monthly_fixed_gross: 110000,
      },
      experience: jobs,
      pay,
    });
    expect(slip.find((x) => x.key === "decl_employer")?.status).toBe("pass");
    expect(slip.find((x) => x.key === "decl_gross")?.status).toBe("fail");
    const letter = checkAgainstDeclaration({
      docType: "experience_letter",
      reading: {
        document_kind: "relieving letter",
        employer: "Infosys Limited",
        employed_from_iso: "2018-07-02",
        employed_to_iso: "2021-03-31",
      },
      experience: jobs,
      pay,
    });
    expect(letter.every((x) => x.status === "pass")).toBe(true);
    const stranger = checkAgainstDeclaration({
      docType: "experience_letter",
      reading: { document_kind: "relieving letter", employer: "Wipro" },
      experience: jobs,
      pay,
    });
    expect(stranger.find((x) => x.key === "decl_employer")?.status).toBe("fail");
  });
});
