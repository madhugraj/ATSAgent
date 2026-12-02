/**
 * CV templates — the formatted-CV model, the no-new-facts check, anonymising
 * and the markdown the branded PDF / Word exports draw. Pure (no db, no
 * React) so the server fn, the review dialog and the tests share it.
 *
 * The AI only restructures; this module decides what survives. Every
 * employer, title, institution, qualification, certification, language,
 * skill, year and number in the formatted CV must appear in the source CV
 * text — anything that cannot be found there is dropped and reported, never
 * kept on trust.
 */
import { z } from "zod";

import type { ProfileRow } from "./docx-layout";

const str = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim().slice(0, max) : v), z.string().max(max));
const optStr = (max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v.trim().slice(0, max) || null : null),
    z.string().max(max).nullable(),
  );
const list = (max: number, itemMax: number) =>
  z.preprocess(
    (v) =>
      Array.isArray(v)
        ? v
            .map((s) => (typeof s === "string" ? s.trim().slice(0, itemMax) : ""))
            .filter(Boolean)
            .slice(0, max)
        : [],
    z.array(z.string()),
  );

export const FormattedCvSchema = z.object({
  headline: optStr(160),
  summary: optStr(1500),
  skills: list(40, 80),
  experience: z.preprocess(
    (v) => (Array.isArray(v) ? v.slice(0, 20) : []),
    z.array(
      z.object({
        title: str(160),
        company: str(160),
        location: optStr(120),
        start: optStr(40),
        end: optStr(40),
        bullets: list(12, 400),
      }),
    ),
  ),
  education: z.preprocess(
    (v) => (Array.isArray(v) ? v.slice(0, 10) : []),
    z.array(
      z.object({
        qualification: str(200),
        institution: str(200),
        year: optStr(40),
      }),
    ),
  ),
  certifications: list(20, 200),
  languages: list(12, 60),
  projects: list(12, 400),
  /** Notice period / availability, only as the CV states it. */
  availability: optStr(160),
  /** Visa or work-permit status, only as the CV states it. */
  visaStatus: optStr(160),
});
export type FormattedCv = z.infer<typeof FormattedCvSchema>;

/** The JSON shape the model is asked for (kept beside the schema it must pass). */
export const FORMATTED_CV_SPEC =
  "{ headline: string | null (current role as written in the CV), summary: string | null (2-4 sentences, only facts the CV states), " +
  "skills: string[] (as written in the CV), experience: [{ title, company, location: string | null, start: string | null, end: string | null, bullets: string[] }] newest first, " +
  "education: [{ qualification, institution, year: string | null }], certifications: string[], languages: string[], projects: string[], availability: string | null (notice period or availability exactly as the CV states it), visaStatus: string | null (visa, work-permit or citizenship status exactly as the CV states it) }";

/* ---------------------------------------------------------- fact check */

const STOP = new Set([
  "the",
  "and",
  "of",
  "in",
  "at",
  "for",
  "a",
  "an",
  "&",
  "ltd",
  "limited",
  "pvt",
  "private",
  "inc",
  "llc",
  "llp",
  "co",
  "corp",
  "corporation",
  "company",
]);

const MONTHS: Record<string, string> = {
  january: "jan",
  february: "feb",
  march: "mar",
  april: "apr",
  june: "jun",
  july: "jul",
  august: "aug",
  september: "sep",
  sept: "sep",
  october: "oct",
  november: "nov",
  december: "dec",
};

export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => MONTHS[w] ?? w)
    .join(" ");
}

/** Meaningful tokens in order (stop words and legal suffixes dropped). */
function tokens(s: string): string[] {
  return normalise(s)
    .split(" ")
    .filter((w) => w && !STOP.has(w));
}

export type SourceIndex = {
  text: string;
  /** Meaningful tokens joined — phrase checks ignore "Pvt Ltd", "the", "&". */
  core: string;
  words: Set<string>;
  numbers: Set<string>;
};

export function indexSource(source: string): SourceIndex {
  const text = ` ${normalise(source)} `;
  return {
    text,
    core: ` ${tokens(source).join(" ")} `,
    words: new Set(text.split(" ").filter(Boolean)),
    numbers: new Set(numbersIn(source)),
  };
}

/**
 * Numbers as written, thousands separators dropped ("1,20,000" → "120000"),
 * a percent sign kept ("40%" is not "40 engineers").
 */
export function numbersIn(s: string): string[] {
  return (s.match(/\d[\d,]*(?:\.\d+)?\s?%?/g) ?? [])
    .map((n) =>
      n
        .replace(/\s/g, "")
        .replace(/,/g, "")
        .replace(/\.0+(?=%|$)/, ""),
    )
    .filter(Boolean);
}

/**
 * The phrase appears in the CV as a whole — contiguous, ignoring case,
 * punctuation, stop words and legal suffixes ("Zoho Corporation Pvt Ltd"
 * matches "Zoho"). Words scattered across the CV never count.
 */
export function foundIn(src: SourceIndex, phrase: string): boolean {
  const n = normalise(phrase);
  if (!n) return false;
  if (src.text.includes(` ${n} `)) return true;
  const t = tokens(phrase);
  return t.length > 0 && src.core.includes(` ${t.join(" ")} `);
}

/** Every number (with its % sign) in the text appears in the CV. */
export function numbersFound(src: SourceIndex, text: string): boolean {
  return numbersIn(text).every((n) => src.numbers.has(n));
}

/**
 * Prose (a summary sentence, a bullet, a project) may be reworded, but every
 * name-like word in it — capitalised words, acronyms, words with digits —
 * must be in the CV, so an invented employer, client or technology drops the
 * line. The first word is exempt (a sentence's first word is capitalised).
 */
export function namesFound(src: SourceIndex, text: string): boolean {
  const words = text.match(/[A-Za-z][A-Za-z0-9+#.&'-]*/g) ?? [];
  return words.slice(1).every((w) => {
    if (!/^[A-Z]|[0-9]/.test(w)) return true;
    const n = normalise(w);
    return !n || n.split(" ").every((p) => STOP.has(p) || src.words.has(p));
  });
}

function proseFound(src: SourceIndex, text: string): boolean {
  return numbersFound(src, text) && namesFound(src, text);
}

const ONGOING = /^(present|current|currently|now|till date|to date|ongoing)$/i;

/** A date must appear as written (month and year), not just share a year. */
function dateFound(src: SourceIndex, d: string | null): boolean {
  if (!d) return true;
  if (ONGOING.test(d.trim())) return true;
  return numbersFound(src, d) && foundIn(src, d);
}

/** Split prose into sentences so one bad sentence does not cost the rest. */
function sentences(s: string): string[] {
  return s.split(/(?<=[.!?])\s+/).filter((x) => x.trim());
}

export type VerifyResult = { cv: FormattedCv; dropped: string[] };

/**
 * Keep only what the source CV supports. Returns the cleaned CV and a
 * plain-language list of what was removed, for the reviewer.
 */
export function verifyAgainstSource(cv: FormattedCv, source: string): VerifyResult {
  const src = indexSource(source);
  const dropped: string[] = [];

  const keepText = (label: string, text: string | null): string | null => {
    if (!text) return null;
    const all = sentences(text);
    const kept = all.filter((s) => proseFound(src, s));
    if (kept.length < all.length)
      dropped.push(
        `${label}: removed ${all.length - kept.length} sentence(s) the CV does not support`,
      );
    return kept.join(" ").trim() || null;
  };
  const keepLines = (label: string, lines: string[]) => {
    const kept = lines.filter((b) => proseFound(src, b));
    if (kept.length < lines.length)
      dropped.push(
        `${label}: removed ${lines.length - kept.length} line(s) the CV does not support`,
      );
    return kept;
  };
  const keepList = (label: string, items: string[], check: (s: string) => boolean) =>
    items.filter((s) => {
      const ok = check(s);
      if (!ok) dropped.push(`${label}: "${s}" is not in the CV`);
      return ok;
    });
  const phrase = (s: string) => foundIn(src, s) && numbersFound(src, s);

  const keepPhrase = (label: string, v: string | null | undefined): string | null => {
    if (!v) return null;
    if (phrase(v)) return v;
    dropped.push(`${label}: "${v}" is not in the CV`);
    return null;
  };

  const headline = cv.headline && phrase(cv.headline) ? cv.headline : null;
  if (cv.headline && !headline) dropped.push(`Headline: "${cv.headline}" is not in the CV`);

  const experience = cv.experience.flatMap((e) => {
    if (!phrase(e.company)) {
      dropped.push(`Experience: employer "${e.company}" is not in the CV — entry removed`);
      return [];
    }
    const title = phrase(e.title) ? e.title : "";
    if (!title && e.title) dropped.push(`Experience: title "${e.title}" is not in the CV`);
    const start = dateFound(src, e.start) ? e.start : null;
    const end = dateFound(src, e.end) ? e.end : null;
    if ((e.start && !start) || (e.end && !end))
      dropped.push(`Experience: a date at "${e.company}" does not match the CV`);
    const location = e.location && phrase(e.location) ? e.location : null;
    if (e.location && !location)
      dropped.push(`Experience: location "${e.location}" is not in the CV`);
    const bullets = keepLines(`Experience at "${e.company}"`, e.bullets);
    return [{ ...e, title, start, end, location, bullets }];
  });

  const education = cv.education.flatMap((ed) => {
    if (!phrase(ed.institution)) {
      dropped.push(`Education: "${ed.institution}" is not in the CV — entry removed`);
      return [];
    }
    const qualification = phrase(ed.qualification) ? ed.qualification : "";
    if (!qualification && ed.qualification)
      dropped.push(`Education: "${ed.qualification}" is not in the CV`);
    const year = dateFound(src, ed.year) ? ed.year : null;
    if (ed.year && !year) dropped.push(`Education: year "${ed.year}" does not match the CV`);
    return [{ ...ed, qualification, year }];
  });

  return {
    cv: {
      headline,
      summary: keepText("Summary", cv.summary),
      skills: keepList("Skill", cv.skills, phrase),
      experience,
      education,
      certifications: keepList("Certification", cv.certifications, phrase),
      languages: keepList("Language", cv.languages, phrase),
      projects: keepLines("Projects", cv.projects),
      availability: keepPhrase("Availability", cv.availability),
      visaStatus: keepPhrase("Visa status", cv.visaStatus),
    },
    dropped,
  };
}

/* ---------------------------------------------------------- anonymising */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SPELLED_EMAIL =
  /\b[a-z0-9._-]+\s*(?:\[at\]|\(at\)|\sat\s)\s*[a-z0-9-]+\s*(?:\[dot\]|\(dot\)|\sdot\s)\s*[a-z]{2,}\b/gi;
const PHONE = /\+?\d[\d\s().-]{6,}\d/g;
const PROFILE_URL = /\b(?:https?:\/\/)?(?:www\.)?(?:linkedin|github)\.com\/\S+/gi;
const YEAR = /^(19|20)\d\d$/;

/** "Priya Raman" → "P. R." — the client sees the profile, not the person. */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((p) => /[A-Za-z]/.test(p))
    .map((p) => `${p.replace(/[^A-Za-z]/g, "")[0]!.toUpperCase()}.`)
    .join(" ");
}

/** A phone-like run that is really a list of years ("2015 2017 2019") is kept. */
function isPhone(m: string): boolean {
  const groups = m.match(/\d+/g) ?? [];
  if (groups.every((g) => YEAR.test(g))) return false;
  return groups.join("").length >= 8;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The candidate's own identifiers, as patterns to remove from any text. */
function identityPatterns(header?: CvHeader): RegExp[] {
  if (!header) return [];
  const out: RegExp[] = [];
  for (const part of header.name.split(/\s+/)) {
    const p = part.replace(/[^\p{L}'-]/gu, "");
    if (p.length >= 2) out.push(new RegExp(`(?<![\\p{L}])${escapeRe(p)}(?![\\p{L}])`, "giu"));
  }
  if (header.email) out.push(new RegExp(escapeRe(header.email), "gi"));
  const digits = (header.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 6) {
    // The last 8+ digits, with any separators between them.
    const tail = digits.slice(-Math.min(10, digits.length));
    out.push(new RegExp(tail.split("").join("[\\s().-]*"), "g"));
  }
  return out;
}

/**
 * Strip contact details that leak through prose (a phone in a bullet, an
 * e-mail in the summary) and, given the candidate, their name, e-mail and
 * phone wherever they appear.
 */
export function scrubContact(s: string, header?: CvHeader): string {
  let out = s;
  for (const re of identityPatterns(header)) out = out.replace(re, "");
  return out
    .replace(EMAIL, "")
    .replace(SPELLED_EMAIL, "")
    .replace(PROFILE_URL, "")
    .replace(PHONE, (m) => (isPhone(m) ? "" : m))
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * What of the candidate's identity is still in an anonymised document —
 * checked again on the final text a person may have edited. Empty = clean.
 */
export function identityLeaks(text: string, header: CvHeader): string[] {
  const leaks: string[] = [];
  for (const part of header.name.split(/\s+/)) {
    const p = part.replace(/[^\p{L}'-]/gu, "");
    if (p.length >= 2 && new RegExp(`(?<![\\p{L}])${escapeRe(p)}(?![\\p{L}])`, "iu").test(text))
      leaks.push(`the name "${p}"`);
  }
  if (header.email && text.toLowerCase().includes(header.email.toLowerCase()))
    leaks.push("the e-mail address");
  const digits = (header.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 6 && text.replace(/\D/g, "").includes(digits.slice(-8)))
    leaks.push("the phone number");
  if (EMAIL.test(text)) leaks.push("an e-mail address");
  EMAIL.lastIndex = 0;
  if (PROFILE_URL.test(text)) leaks.push("a profile link");
  PROFILE_URL.lastIndex = 0;
  return [...new Set(leaks)];
}

/* ---------------------------------------------------------- rendering */

export type CvSlot =
  "summary" | "skills" | "experience" | "education" | "certifications" | "languages" | "projects";

export const DEFAULT_CV_SECTIONS: { slot: CvSlot; heading: string }[] = [
  { slot: "summary", heading: "Profile summary" },
  { slot: "skills", heading: "Key skills" },
  { slot: "experience", heading: "Professional experience" },
  { slot: "education", heading: "Education" },
  { slot: "certifications", heading: "Certifications" },
  { slot: "projects", heading: "Projects" },
  { slot: "languages", heading: "Languages" },
];

const SLOT_WORDS: [CvSlot, RegExp][] = [
  ["certifications", /certif|licen[cs]e|accredit/i],
  ["education", /educat|qualif|academ|degree/i],
  ["experience", /experien|employ|career|work history|professional history/i],
  ["skills", /skill|competenc|expertise|technolog|tools/i],
  ["languages", /language/i],
  ["projects", /project|achievement|accomplish/i],
  ["summary", /summary|profile|objective|about|overview/i],
];

/** Which content a template heading carries ("Career history" → experience); null = none. */
export function slotForHeading(heading: string): CvSlot | null {
  for (const [slot, re] of SLOT_WORDS) if (re.test(heading)) return slot;
  return null;
}

/** The template's headings in order, each bound to a slot; built-in order when it has none. */
export function cvSections(templateHeadings: string[]): { slot: CvSlot; heading: string }[] {
  const mapped = templateHeadings
    .map((h) => ({ slot: slotForHeading(h), heading: h }))
    .filter((s): s is { slot: CvSlot; heading: string } => s.slot !== null);
  if (!mapped.length) return DEFAULT_CV_SECTIONS;
  // A slot the template does not name still has content — append it under
  // the built-in heading so nothing the CV says is silently lost.
  const used = new Set(mapped.map((s) => s.slot));
  return [...mapped, ...DEFAULT_CV_SECTIONS.filter((s) => !used.has(s.slot))];
}

export type CvHeader = {
  name: string;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
};

/** The formatted CV as the markdown the branded PDF / Word exports draw. */
export function cvToMarkdown(
  cv: FormattedCv,
  opts: {
    header: CvHeader;
    templateHeadings: string[];
    anonymise: boolean;
    closingNote?: string | null;
    profileTable?: ProfileRow[];
  },
): string {
  const clean = (s: string) => (opts.anonymise ? scrubContact(s, opts.header) : s);
  const out: string[] = [];
  const contact = opts.anonymise
    ? [opts.header.location]
    : [opts.header.email, opts.header.phone, opts.header.location];
  const table = profileTableRows(cv, opts.profileTable ?? [], opts.header, opts.anonymise);
  if (table.length) {
    out.push("| | |", "|---|---|");
    for (const [label, value] of table) out.push(`| ${cell(label)} | ${cell(clean(value))} |`);
    out.push("");
  }
  // The table carries the role and contact details — no subtitle line under it.
  const sub = table.length
    ? []
    : [cv.headline, ...contact].filter(Boolean).map((s) => clean(String(s)));
  if (sub.length) out.push(sub.join(" · "), "");

  // A slot the template only shows as a table row (e.g. "Relevant skills")
  // is not appended again as its own section.
  const named = new Set(opts.templateHeadings.map(slotForHeading));
  const inTable = new Set(table.map(([label]) => slotForHeading(label)));
  for (const { slot, heading } of cvSections(opts.templateHeadings)) {
    if (inTable.has(slot) && !named.has(slot)) continue;
    const body: string[] = [];
    if (slot === "summary" && cv.summary) body.push(clean(cv.summary));
    if (slot === "skills" && cv.skills.length) body.push(cv.skills.map(clean).join(" · "));
    if (slot === "experience")
      for (const e of cv.experience) {
        body.push(`### ${clean([e.title, e.company].filter(Boolean).join(" — "))}`);
        const when = [e.start, e.end].filter(Boolean).join(" – ");
        const meta = [when, e.location].filter(Boolean).join(" · ");
        if (meta) body.push(clean(meta));
        for (const b of e.bullets) body.push(`- ${clean(b)}`);
        body.push("");
      }
    if (slot === "education")
      for (const ed of cv.education)
        body.push(
          `- ${[ed.qualification, ed.institution, ed.year]
            .filter((x): x is string => Boolean(x))
            .map(clean)
            .join(", ")}`,
        );
    if (slot === "certifications") for (const c of cv.certifications) body.push(`- ${clean(c)}`);
    if (slot === "projects") for (const p of cv.projects) body.push(`- ${clean(p)}`);
    if (slot === "languages" && cv.languages.length) body.push(clean(cv.languages.join(" · ")));
    if (body.length) out.push(`## ${heading}`, ...body, "");
  }
  if (opts.closingNote?.trim()) out.push(opts.closingNote.trim());
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------- profile table */

/** Escape a markdown table cell; line breaks become `<br>`. */
function cell(s: string) {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim();
}

/**
 * The template's profile rows with values: fixed text from the template, or
 * what the (already fact-checked) CV states for a recognised label. Unknown
 * labels stay blank for the recruiter to complete.
 */
export function profileTableRows(
  cv: FormattedCv,
  rows: ProfileRow[],
  header: CvHeader,
  anonymise: boolean,
): [string, string][] {
  return rows.map(({ label, value }) => {
    if (value) return [label, value];
    const l = label.toLowerCase();
    let v: string | null = null;
    if (/\bname\b/.test(l) && !/supplier|contact|company|client/.test(l))
      v = anonymise ? initials(header.name) : header.name;
    else if (/location|based|city|country/.test(l)) v = header.location ?? null;
    else if (/notice|availab/.test(l)) v = cv.availability ?? null;
    else if (/visa|permit|right to work|citizen|nationality/.test(l)) v = cv.visaStatus ?? null;
    else if (/language/.test(l)) v = cv.languages.join(", ") || null;
    else if (/skill|technolog|competenc/.test(l)) v = cv.skills.slice(0, 12).join(", ") || null;
    else if (/title|role|position|headline/.test(l)) v = cv.headline ?? null;
    else if (/e-?mail/.test(l) && !anonymise) v = header.email ?? null;
    else if (/phone|mobile|tel/.test(l) && !anonymise) v = header.phone ?? null;
    return [label, v ?? ""];
  });
}

export function cvTitle(name: string, anonymise: boolean): string {
  return anonymise ? `Candidate ${initials(name)}` : name;
}

/* ---------------------------------------------------------- stock templates */

export type CvLayout = {
  /** Section headings in order (empty = the built-in order). */
  headings: string[];
  anonymise: boolean;
  /** At most this many bullets per role (one-page layouts). */
  maxBullets?: number;
  /** Content left out of this layout. */
  omit?: CvSlot[];
  accentColor?: string;
  closingNote?: string | null;
  profileTable?: ProfileRow[];
};

/**
 * Platform stock CV templates — available to every organisation without any
 * setup, maintained here (not per client). An organisation's own CV
 * templates sit beside them in every picker.
 */
export const STOCK_CV_TEMPLATES: { key: string; name: string; layout: CvLayout }[] = [
  {
    key: "standard",
    name: "Standard",
    layout: { headings: [], anonymise: false },
  },
  {
    key: "stock:client_anonymised",
    name: "Anonymised client submission",
    layout: {
      headings: [
        "Candidate overview",
        "Core skills",
        "Career history",
        "Education",
        "Certifications",
      ],
      anonymise: true,
    },
  },
  {
    key: "stock:one_page",
    name: "One-page summary",
    layout: {
      headings: ["Summary", "Key skills", "Experience", "Education"],
      anonymise: false,
      maxBullets: 3,
      omit: ["projects", "languages", "certifications"],
    },
  },
];

/** Apply a layout's limits to a verified CV before rendering. */
export function applyLayout(cv: FormattedCv, layout: CvLayout): FormattedCv {
  const omit = new Set(layout.omit ?? []);
  return {
    ...cv,
    summary: omit.has("summary") ? null : cv.summary,
    skills: omit.has("skills") ? [] : cv.skills,
    experience: omit.has("experience")
      ? []
      : cv.experience.map((e) => ({
          ...e,
          bullets: layout.maxBullets ? e.bullets.slice(0, layout.maxBullets) : e.bullets,
        })),
    education: omit.has("education") ? [] : cv.education,
    certifications: omit.has("certifications") ? [] : cv.certifications,
    languages: omit.has("languages") ? [] : cv.languages,
    projects: omit.has("projects") ? [] : cv.projects,
  };
}
