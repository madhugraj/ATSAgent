import { describe, expect, test } from "bun:test";

import {
  FormattedCvSchema,
  cvToMarkdown,
  profileTableRows,
  verifyAgainstSource,
} from "../src/lib/cv-format";
import { readDocxLayout } from "../src/lib/docx-layout";
import { parseJdMarkdown } from "../src/lib/jd-pdf";
import { CvTemplateConfig } from "../src/lib/templates.server";

const p = (t: string, extra = "") =>
  `<w:p>${extra}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const tc = (inner: string, fill?: string) =>
  `<w:tc><w:tcPr>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ""}</w:tcPr>${inner}</w:tc>`;
const tr = (label: string, value = "") =>
  `<w:tr>${tc(p(label), "DAE6EA")}${tc(
    value
      ? value
          .split("\n")
          .map((v) => p(v))
          .join("")
      : "<w:p/>",
    "auto",
  )}</w:tr>`;

const DOC = `<w:document><w:body>
<w:tbl>${tr("Job Title:")}${tr("Supplier Contact Details:", "Jane Doe\nTalent Coordinator")}${tr("Name:")}${tr("Visa Status:")}${tr("Languages:")}</w:tbl>
${p("SUMMARY", '<w:pPr><w:rPr><w:b/><w:color w:val="1F4E79"/></w:rPr></w:pPr><w:r><w:rPr><w:b/><w:color w:val="1F4E79"/></w:rPr></w:r>')}
${p("EXPERIENCE", '<w:r><w:rPr><w:b/><w:color w:val="1F4E79"/></w:rPr></w:r>')}
${p("Hidden &amp; text")}
</w:body></w:document>`;

describe("Word template layout", () => {
  const l = readDocxLayout({
    document: DOC,
    headers: [`<w:hdr>${p("&quot;Confidential profile&quot;")}</w:hdr>`],
    footers: [`<w:ftr>${p("Terms of Business apply.")}${p("1")}</w:ftr>`, "<w:ftr/>"],
  });

  test("reads the label/value table, its shading and fixed values", () => {
    expect(l.profileTable.map((r) => r.label)).toEqual([
      "Job Title",
      "Supplier Contact Details",
      "Name",
      "Visa Status",
      "Languages",
    ]);
    expect(l.profileTable[1]!.value).toBe("Jane Doe\nTalent Coordinator");
    expect(l.profileTable[0]!.value).toBeNull();
    expect(l.tableFill).toBe("#dae6ea");
  });

  test("reads the heading colour and the page header/footer notices", () => {
    expect(l.headingColor).toBe("#1f4e79");
    expect(l.headerNote).toBe('"Confidential profile"');
    expect(l.footerNote).toBe("Terms of Business apply.");
  });

  test("a document without a label table yields none", () => {
    expect(readDocxLayout({ document: `<w:body>${p("Just text")}</w:body>` }).profileTable).toEqual(
      [],
    );
  });
});

const SOURCE = `Carlos Ruiz, Madrid. Senior .NET Project Manager. Notice period: 30 days.
EU citizen. Languages: Spanish, English. Skills: .NET, Azure DevOps, SQL Server.
${"Led delivery of CRM platforms for banking clients. ".repeat(6)}`;

const base = FormattedCvSchema.parse({
  headline: "Senior .NET Project Manager",
  skills: [".NET", "Azure DevOps", "SQL Server"],
  languages: ["Spanish", "English"],
  availability: "Notice period: 30 days",
  visaStatus: "Green card holder",
});

describe("profile table fill", () => {
  test("availability and visa only survive when the CV states them", () => {
    const { cv, dropped } = verifyAgainstSource(base, SOURCE);
    expect(cv.availability).toBe("Notice period: 30 days");
    expect(cv.visaStatus).toBeNull();
    expect(dropped.join(" ")).toContain("Green card holder");
  });

  const rows = [
    { label: "Job Title", value: null },
    { label: "Supplier Contact Details", value: "Jane Doe\nTalent Coordinator" },
    { label: "Name", value: null },
    { label: "Current Location", value: null },
    { label: "Availability / Notice Period", value: null },
    { label: "Visa Status", value: null },
    { label: "Languages", value: null },
    { label: "Relevant skills", value: null },
  ];
  const header = { name: "Carlos Ruiz", location: "Madrid", email: "c@x.es", phone: "123" };

  test("fixed values stay; known labels fill from the checked CV; anonymising gives initials", () => {
    const { cv } = verifyAgainstSource(base, SOURCE);
    const out = Object.fromEntries(profileTableRows(cv, rows, header, true));
    expect(out["Supplier Contact Details"]).toBe("Jane Doe\nTalent Coordinator");
    expect(out["Name"]).toBe("C. R.");
    expect(out["Current Location"]).toBe("Madrid");
    expect(out["Availability / Notice Period"]).toBe("Notice period: 30 days");
    expect(out["Visa Status"]).toBe("");
    expect(out["Languages"]).toBe("Spanish, English");
    expect(out["Job Title"]).toBe("Senior .NET Project Manager");
  });

  test("the table round-trips through markdown into the export blocks", () => {
    const { cv } = verifyAgainstSource(base, SOURCE);
    const md = cvToMarkdown(cv, {
      header,
      templateHeadings: [],
      anonymise: false,
      profileTable: rows,
    });
    const table = parseJdMarkdown(md).find((b) => b.type === "table");
    expect(table?.type).toBe("table");
    const r = (table as { rows: [string, string][] }).rows;
    expect(r).toHaveLength(8);
    expect(r[1]).toEqual(["Supplier Contact Details", "Jane Doe\nTalent Coordinator"]);
    expect(r[2]).toEqual(["Name", "Carlos Ruiz"]);
    // contact details are in the table, not repeated under it
    expect(md).not.toContain("c@x.es");
  });

  test("a pipe in a value cannot split the cell", () => {
    const md = cvToMarkdown(base, {
      header,
      templateHeadings: [],
      anonymise: false,
      profileTable: [{ label: "Contact", value: "A | B" }],
    });
    const t = parseJdMarkdown(md).find((b) => b.type === "table") as { rows: [string, string][] };
    expect(t.rows[0]).toEqual(["Contact", "A | B"]);
  });
});

test("cv template config keeps the layout fields and rejects bad colours", () => {
  const c = CvTemplateConfig.parse({
    profileTable: [
      { label: "Name", value: "" },
      { label: "Supplier", value: "Jane" },
    ],
    tableFill: "#DAE6EA",
    headerNote: "  Notice  ",
  });
  expect(c.profileTable).toEqual([
    { label: "Name", value: null },
    { label: "Supplier", value: "Jane" },
  ]);
  expect(c.tableFill).toBe("#DAE6EA");
  expect(c.headerNote).toBe("Notice");
  expect(CvTemplateConfig.safeParse({ tableFill: "red" }).success).toBe(false);
  expect(CvTemplateConfig.parse({}).profileTable).toEqual([]);
});

test("a slot shown only as a table row is not repeated as a section", () => {
  const md = cvToMarkdown(base, {
    header: { name: "Carlos Ruiz" },
    templateHeadings: ["Summary", "Languages"],
    anonymise: false,
    profileTable: [
      { label: "Relevant skills", value: null },
      { label: "Job Title", value: null },
    ],
  });
  expect(md).not.toContain("## Key skills");
  expect(md.match(/Senior \.NET Project Manager/g)).toHaveLength(1);
});
