import { describe, expect, test } from "bun:test";

import {
  FormattedCvSchema,
  STOCK_CV_TEMPLATES,
  applyLayout,
  cvSections,
  cvTitle,
  cvToMarkdown,
  identityLeaks,
  initials,
  scrubContact,
  slotForHeading,
  verifyAgainstSource,
  type FormattedCv,
} from "../src/lib/cv-format";
import { CvTemplateConfig } from "../src/lib/templates.server";

const SOURCE = `Priya Raman
priya.raman@example.com | +91 98765 43210 | Chennai
Senior Software Engineer at Zoho Corporation Pvt Ltd, Jan 2019 - Present
- Led a team of 6 engineers building the billing service
- Cut invoice latency by 40%
Software Engineer, Freshworks, 2016 - 2018
B.E. Computer Science, Anna University, 2016
Skills: Java, Kotlin, PostgreSQL, Kafka
AWS Certified Solutions Architect – Associate
Languages: English, Tamil`;

function cv(over: Partial<FormattedCv> = {}): FormattedCv {
  return FormattedCvSchema.parse({
    headline: "Senior Software Engineer",
    summary: "Senior Software Engineer at Zoho. Led a team of 6 engineers.",
    skills: ["Java", "Kotlin", "PostgreSQL", "Kafka"],
    experience: [
      {
        title: "Senior Software Engineer",
        company: "Zoho Corporation",
        location: "Chennai",
        start: "Jan 2019",
        end: "Present",
        bullets: ["Led a team of 6 engineers building the billing service", "Cut latency by 40%"],
      },
      {
        title: "Software Engineer",
        company: "Freshworks",
        location: null,
        start: "2016",
        end: "2018",
        bullets: [],
      },
    ],
    education: [
      { qualification: "B.E. Computer Science", institution: "Anna University", year: "2016" },
    ],
    certifications: ["AWS Certified Solutions Architect – Associate"],
    languages: ["English", "Tamil"],
    projects: [],
    ...over,
  });
}

describe("verifyAgainstSource — no new facts", () => {
  test("a faithful rewrite survives untouched", () => {
    const { cv: out, dropped } = verifyAgainstSource(cv(), SOURCE);
    expect(dropped).toEqual([]);
    expect(out.experience).toHaveLength(2);
    expect(out.skills).toEqual(["Java", "Kotlin", "PostgreSQL", "Kafka"]);
  });

  test("an invented employer is removed with its entry", () => {
    const base = cv();
    const { cv: out, dropped } = verifyAgainstSource(
      cv({
        experience: [
          ...base.experience,
          {
            title: "Architect",
            company: "Google",
            location: null,
            start: null,
            end: null,
            bullets: [],
          },
        ],
      }),
      SOURCE,
    );
    expect(out.experience.map((e) => e.company)).not.toContain("Google");
    expect(dropped.some((d) => d.includes("Google"))).toBe(true);
  });

  test("an invented figure drops the line, not the entry", () => {
    const base = cv();
    const first = base.experience[0]!;
    const { cv: out, dropped } = verifyAgainstSource(
      cv({
        experience: [
          { ...first, bullets: [...first.bullets, "Saved $2M a year"] },
          base.experience[1]!,
        ],
      }),
      SOURCE,
    );
    expect(out.experience[0]!.bullets).not.toContain("Saved $2M a year");
    expect(out.experience[0]!.bullets).toHaveLength(2);
    expect(dropped.length).toBe(1);
  });

  test("a computed total in the summary is removed sentence by sentence", () => {
    const { cv: out } = verifyAgainstSource(
      cv({ summary: "Engineer with 9+ years of experience. Led a team of 6 engineers." }),
      SOURCE,
    );
    expect(out.summary).toBe("Led a team of 6 engineers.");
  });

  test("skills, certifications, languages and dates must be in the CV", () => {
    const { cv: out, dropped } = verifyAgainstSource(
      cv({
        skills: ["Java", "Rust"],
        certifications: ["CKA"],
        languages: ["English", "Hindi"],
        education: [
          { qualification: "B.E. Computer Science", institution: "Anna University", year: "2015" },
        ],
      }),
      SOURCE,
    );
    expect(out.skills).toEqual(["Java"]);
    expect(out.certifications).toEqual([]);
    expect(out.languages).toEqual(["English"]);
    expect(out.education[0]!.year).toBeNull();
    expect(dropped.length).toBe(4);
  });
});

describe("anonymising", () => {
  test("initials and contact scrubbing", () => {
    expect(initials("priya raman")).toBe("P. R.");
    expect(cvTitle("Priya Raman", true)).toBe("Candidate P. R.");
    expect(scrubContact("Reach me at priya@x.com or +91 98765 43210, linkedin.com/in/priya")).toBe(
      "Reach me at or,",
    );
    expect(scrubContact("Shipped releases in 2015 2017 2019")).toBe(
      "Shipped releases in 2015 2017 2019",
    );
    expect(scrubContact("Worked 2016-2018 on 3 products")).toBe("Worked 2016-2018 on 3 products");
  });

  test("anonymised markdown carries no e-mail or phone", () => {
    const md = cvToMarkdown(cv({ summary: "Contact priya.raman@example.com for details." }), {
      header: {
        name: "Priya Raman",
        email: "priya.raman@example.com",
        phone: "+91 98765 43210",
        location: "Chennai",
      },
      templateHeadings: [],
      anonymise: true,
    });
    expect(md).not.toContain("@");
    expect(md).not.toContain("98765");
    expect(md).toContain("Chennai");
  });
});

describe("template sections", () => {
  test("headings map onto CV content; unnamed content is appended, not lost", () => {
    expect(slotForHeading("Career History")).toBe("experience");
    expect(slotForHeading("Academic Qualifications")).toBe("education");
    expect(slotForHeading("Core Competencies")).toBe("skills");
    expect(slotForHeading("Declaration")).toBeNull();
    const s = cvSections(["Profile", "Career History", "Core Competencies"]).map((x) => x.slot);
    expect(s.slice(0, 3)).toEqual(["summary", "experience", "skills"]);
    expect(s).toContain("education");
  });

  test("markdown follows the template's heading order and closing note", () => {
    const md = cvToMarkdown(cv(), {
      header: { name: "Priya Raman", email: "p@x.com", location: "Chennai" },
      templateHeadings: ["Career History", "Profile"],
      anonymise: false,
      closingNote: "Submitted by Acme Staffing",
    });
    expect(md.indexOf("## Career History")).toBeLessThan(md.indexOf("## Profile"));
    expect(md).toContain("### Senior Software Engineer — Zoho Corporation");
    expect(md.trim().endsWith("Submitted by Acme Staffing")).toBe(true);
    expect(md).toContain("p@x.com");
  });
});

test("cv template config defaults and coercion", () => {
  const c = CvTemplateConfig.parse({ sections: ["Profile", "Experience"], anonymise: "true" });
  expect(c.anonymise).toBe(true);
  expect(c.sections.map((s) => s.heading)).toEqual(["Profile", "Experience"]);
  expect(CvTemplateConfig.parse({}).anonymise).toBe(false);
});

describe("review fixes — no-new-facts", () => {
  test("an invented name in prose drops the line even without a figure", () => {
    const base = cv();
    const first = base.experience[0]!;
    const { cv: out } = verifyAgainstSource(
      cv({
        summary: "Backend engineer at Zoho. Led the migration to AWS for Deloitte.",
        experience: [
          { ...first, bullets: [...first.bullets, "Rolled out Kubernetes across teams"] },
          base.experience[1]!,
        ],
      }),
      SOURCE,
    );
    expect(out.summary).toBe("Backend engineer at Zoho.");
    expect(out.experience[0]!.bullets).not.toContain("Rolled out Kubernetes across teams");
  });

  test("an employer must appear as a phrase, not as scattered words", () => {
    const src = `${SOURCE}\nUsed Microsoft Excel for research reports.`;
    const base = cv();
    const { cv: out } = verifyAgainstSource(
      cv({
        experience: [
          ...base.experience,
          {
            title: "Intern",
            company: "Microsoft Research",
            location: null,
            start: null,
            end: null,
            bullets: [],
          },
        ],
      }),
      src,
    );
    expect(out.experience.map((e) => e.company)).not.toContain("Microsoft Research");
  });

  test("a percentage must be a percentage and a month must match", () => {
    const src = "Zoho Corporation, Jan 2019 - Present\n- Mentored 40 engineers";
    const { cv: out } = verifyAgainstSource(
      FormattedCvSchema.parse({
        experience: [
          {
            title: "",
            company: "Zoho Corporation",
            start: "Nov 2019",
            end: "Present",
            bullets: ["Cut costs by 40%", "Mentored 40 engineers"],
          },
        ],
      }),
      src,
    );
    expect(out.experience[0]!.bullets).toEqual(["Mentored 40 engineers"]);
    expect(out.experience[0]!.start).toBeNull();
    const ok = verifyAgainstSource(
      FormattedCvSchema.parse({
        experience: [{ title: "", company: "Zoho", start: "January 2019", end: "Present" }],
      }),
      src,
    );
    expect(ok.cv.experience[0]!.start).toBe("January 2019");
  });
});

describe("review fixes — anonymising", () => {
  const header = {
    name: "Priya Raman",
    email: "priya.raman@example.com",
    phone: "+91 98765 43210",
    location: "Chennai",
  };

  test("the candidate's name, e-mail and phone are removed from prose", () => {
    const md = cvToMarkdown(
      cv({
        headline: "Senior Software Engineer",
        summary:
          "Priya Raman is a backend engineer. Reach Priya on 98765-43210 or priya at gmail dot com.",
      }),
      { header, templateHeadings: [], anonymise: true },
    );
    expect(md).not.toMatch(/priya|raman/i);
    expect(md.replace(/\D/g, "")).not.toContain("98765");
    expect(identityLeaks(md, header)).toEqual([]);
  });

  test("an edited anonymised CV that brings the name back is flagged", () => {
    expect(identityLeaks("Profile of Priya, Chennai", header)).toEqual(['the name "Priya"']);
    expect(identityLeaks("Call 9876543210", header)).toEqual(["the phone number"]);
    expect(identityLeaks("Candidate P. R. · Chennai", header)).toEqual([]);
  });
});

describe("platform stock templates", () => {
  test("Standard, anonymised and one-page exist with unique keys", () => {
    const keys = STOCK_CV_TEMPLATES.map((t) => t.key);
    expect(keys).toEqual(["standard", "stock:client_anonymised", "stock:one_page"]);
    expect(
      STOCK_CV_TEMPLATES.find((t) => t.key === "stock:client_anonymised")!.layout.anonymise,
    ).toBe(true);
  });

  test("the one-page layout caps bullets and leaves out the long tail", () => {
    const onePage = STOCK_CV_TEMPLATES.find((t) => t.key === "stock:one_page")!.layout;
    const base = cv({ projects: ["Built a billing service"] });
    const first = base.experience[0]!;
    const out = applyLayout(
      { ...base, experience: [{ ...first, bullets: ["a", "b", "c", "d", "e"] }] },
      onePage,
    );
    expect(out.experience[0]!.bullets).toEqual(["a", "b", "c"]);
    expect(out.projects).toEqual([]);
    expect(out.languages).toEqual([]);
    expect(out.certifications).toEqual([]);
    const md = cvToMarkdown(out, {
      header: { name: "Priya Raman" },
      templateHeadings: onePage.headings,
      anonymise: false,
    });
    expect(md).not.toContain("## Languages");
    expect(md.indexOf("## Summary")).toBeLessThan(md.indexOf("## Experience"));
  });
});
