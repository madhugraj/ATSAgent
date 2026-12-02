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
});
export type FormattedCv = z.infer<typeof FormattedCvSchema>;

/** The JSON shape the model is asked for (kept beside the schema it must pass). */
export const FORMATTED_CV_SPEC =
  "{ headline: string | null (current role as written in the CV), summary: string | null (2-4 sentences, only facts the CV states), " +
  "skills: string[] (as written in the CV), experience: [{ title, company, location: string | null, start: string | null, end: string | null, bullets: string[] }] newest first, " +
  "education: [{ qualification, institution, year: string | null }], certifications: string[], languages: string[], projects: string[] }";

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

export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type SourceIndex = { text: string; words: Set<string>; numbers: Set<string> };

export function indexSource(source: string): SourceIndex {
  const text = ` ${normalise(source)} `;
  return {
    text,
    words: new Set(text.split(" ").filter(Boolean)),
    numbers: new Set(numbersIn(source)),
  };
}

/** Numbers as written, thousands separators dropped ("1,20,000" → "120000"). */
export function numbersIn(s: string): string[] {
  return (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
    .map((n) => n.replace(/,/g, "").replace(/\.0+$/, ""))
    .filter(Boolean);
}

/** The phrase appears in the CV — verbatim (normalised) or every meaningful word of it. */
export function foundIn(src: SourceIndex, phrase: string): boolean {
  const n = normalise(phrase);
  if (!n) return false;
  if (src.text.includes(` ${n} `)) return true;
  const words = n.split(" ").filter((w) => !STOP.has(w));
  if (!words.length) return false;
  return words.every((w) => src.words.has(w));
}

/** Every number in the text appears in the CV. */
export function numbersFound(src: SourceIndex, text: string): boolean {
  return numbersIn(text).every((n) => src.numbers.has(n));
}

const ONGOING = /^(present|current|currently|now|till date|to date|ongoing)$/i;

function dateFound(src: SourceIndex, d: string | null): boolean {
  if (!d) return true;
  if (ONGOING.test(d.trim())) return true;
  return numbersFound(src, d);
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
    const kept = sentences(text).filter((s) => numbersFound(src, s));
    if (kept.length < sentences(text).length)
      dropped.push(`${label}: removed a sentence with a figure the CV does not state`);
    return kept.join(" ").trim() || null;
  };
  const keepList = (label: string, items: string[], check: (s: string) => boolean) =>
    items.filter((s) => {
      const ok = check(s);
      if (!ok) dropped.push(`${label}: "${s}" is not in the CV`);
      return ok;
    });

  const headline =
    cv.headline && foundIn(src, cv.headline) && numbersFound(src, cv.headline) ? cv.headline : null;
  if (cv.headline && !headline) dropped.push(`Headline: "${cv.headline}" is not in the CV`);

  const experience = cv.experience.flatMap((e) => {
    if (!foundIn(src, e.company)) {
      dropped.push(`Experience: employer "${e.company}" is not in the CV — entry removed`);
      return [];
    }
    const title = foundIn(src, e.title) ? e.title : "";
    if (!title && e.title) dropped.push(`Experience: title "${e.title}" is not in the CV`);
    const start = dateFound(src, e.start) ? e.start : null;
    const end = dateFound(src, e.end) ? e.end : null;
    if ((e.start && !start) || (e.end && !end))
      dropped.push(`Experience: a date at "${e.company}" does not match the CV`);
    const location = e.location && foundIn(src, e.location) ? e.location : null;
    const bullets = e.bullets.filter((b) => numbersFound(src, b));
    if (bullets.length < e.bullets.length)
      dropped.push(
        `Experience at "${e.company}": removed a line with a figure the CV does not state`,
      );
    return [{ ...e, title, start, end, location, bullets }];
  });

  const education = cv.education.flatMap((ed) => {
    if (!foundIn(src, ed.institution)) {
      dropped.push(`Education: "${ed.institution}" is not in the CV — entry removed`);
      return [];
    }
    const qualification = foundIn(src, ed.qualification) ? ed.qualification : "";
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
      skills: keepList("Skill", cv.skills, (s) => foundIn(src, s)),
      experience,
      education,
      certifications: keepList(
        "Certification",
        cv.certifications,
        (s) => foundIn(src, s) && numbersFound(src, s),
      ),
      languages: keepList("Language", cv.languages, (s) => foundIn(src, s)),
      projects: cv.projects.filter((p) => {
        const ok = numbersFound(src, p);
        if (!ok) dropped.push("Projects: removed a line with a figure the CV does not state");
        return ok;
      }),
    },
    dropped,
  };
}

/* ---------------------------------------------------------- anonymising */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const PROFILE_URL = /\b(?:https?:\/\/)?(?:www\.)?(?:linkedin|github)\.com\/\S+/gi;

/** "Priya Raman" → "P. R." — the client sees the profile, not the person. */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => `${p[0]!.toUpperCase()}.`)
    .join(" ");
}

/** Strip contact details that leak through prose (a phone in a bullet, an e-mail in the summary). */
export function scrubContact(s: string): string {
  return s
    .replace(EMAIL, "")
    .replace(PROFILE_URL, "")
    .replace(PHONE, (m) => (numbersIn(m).join("").length >= 10 ? "" : m))
    .replace(/\s{2,}/g, " ")
    .trim();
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
  },
): string {
  const clean = (s: string) => (opts.anonymise ? scrubContact(s) : s);
  const out: string[] = [];
  const contact = opts.anonymise
    ? [opts.header.location]
    : [opts.header.email, opts.header.phone, opts.header.location];
  const sub = [cv.headline, ...contact].filter(Boolean).map((s) => clean(String(s)));
  if (sub.length) out.push(sub.join(" · "), "");

  for (const { slot, heading } of cvSections(opts.templateHeadings)) {
    const body: string[] = [];
    if (slot === "summary" && cv.summary) body.push(clean(cv.summary));
    if (slot === "skills" && cv.skills.length) body.push(cv.skills.map(clean).join(" · "));
    if (slot === "experience")
      for (const e of cv.experience) {
        body.push(`### ${[e.title, e.company].filter(Boolean).join(" — ")}`);
        const when = [e.start, e.end].filter(Boolean).join(" – ");
        const meta = [when, e.location].filter(Boolean).join(" · ");
        if (meta) body.push(meta);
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
    if (slot === "languages" && cv.languages.length) body.push(cv.languages.join(" · "));
    if (body.length) out.push(`## ${heading}`, ...body, "");
  }
  if (opts.closingNote?.trim()) out.push(opts.closingNote.trim());
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cvTitle(name: string, anonymise: boolean): string {
  return anonymise ? `Candidate ${initials(name)}` : name;
}
