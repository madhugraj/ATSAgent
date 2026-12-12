/**
 * Checks on a pre-onboarding document: what the candidate typed, what the
 * extraction agent read off the page, and what we already hold on record.
 *
 * Pure functions, shared by the server (which stores the result) and the
 * candidate page (which lists the ID types and validates the typed number).
 * A check never approves anything: a failure tells the candidate why at once
 * so they can replace the file, and every result sits in front of HR, who
 * still validates each document against the original.
 */

export type IdType = {
  key: string;
  label: string;
  /** Format of the number as issued; null when the format varies too much to check. */
  pattern: RegExp | null;
  example: string;
  /** Words a reading of this ID tends to carry in its document kind. */
  kindWords: string[];
};

const PASSPORT: IdType = {
  key: "passport",
  label: "Passport",
  pattern: /^[A-Z0-9]{6,9}$/,
  example: "K1234567",
  kindWords: ["passport"],
};
const DRIVING: IdType = {
  key: "driving_licence",
  label: "Driving licence",
  pattern: null,
  example: "",
  kindWords: ["driving", "driver", "licence", "license"],
};

/** Government photo IDs accepted in each country (by the organisation's headquarters). */
const ID_TYPES: Record<string, IdType[]> = {
  india: [
    {
      key: "pan",
      label: "PAN card",
      pattern: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
      example: "ABCDE1234F",
      kindWords: ["pan", "permanent account", "income tax"],
    },
    {
      key: "aadhaar",
      label: "Aadhaar",
      pattern: /^[2-9][0-9]{11}$/,
      example: "2345 6789 0123",
      kindWords: ["aadhaar", "aadhar", "uidai", "unique identification"],
    },
    { ...PASSPORT, pattern: /^[A-Z][0-9]{7}$/ },
    {
      key: "voter_id",
      label: "Voter ID (EPIC)",
      pattern: /^[A-Z]{3}[0-9]{7}$/,
      example: "ABC1234567",
      kindWords: ["voter", "election", "epic"],
    },
    { ...DRIVING, pattern: /^[A-Z]{2}[0-9]{2}[0-9A-Z]{7,13}$/, example: "TN0120190001234" },
  ],
  "united arab emirates": [
    {
      key: "emirates_id",
      label: "Emirates ID",
      pattern: /^784[0-9]{12}$/,
      example: "784-1990-1234567-1",
      kindWords: ["emirates", "identity card", "resident"],
    },
    PASSPORT,
  ],
  "united kingdom": [PASSPORT, DRIVING],
  "united states": [
    PASSPORT,
    DRIVING,
    {
      key: "state_id",
      label: "State ID",
      pattern: null,
      example: "",
      kindWords: ["identification"],
    },
  ],
};
const DEFAULT_ID_TYPES: IdType[] = [
  PASSPORT,
  {
    key: "national_id",
    label: "National ID card",
    pattern: null,
    example: "",
    kindWords: ["national", "identity", "identification"],
  },
  DRIVING,
];

const COUNTRY_ALIASES: Record<string, string> = {
  in: "india",
  ind: "india",
  ae: "united arab emirates",
  uae: "united arab emirates",
  gb: "united kingdom",
  uk: "united kingdom",
  us: "united states",
  usa: "united states",
  "united states of america": "united states",
};

export function idTypesFor(country: string | null | undefined): IdType[] {
  const c = (country ?? "").trim().toLowerCase();
  return ID_TYPES[COUNTRY_ALIASES[c] ?? c] ?? DEFAULT_ID_TYPES;
}

export function findIdType(country: string | null | undefined, key: string): IdType | null {
  return (
    idTypesFor(country).find((t) => t.key === key) ??
    DEFAULT_ID_TYPES.find((t) => t.key === key) ??
    null
  );
}

/** Upper-case letters and digits only — "abcde 1234-f" and "ABCDE1234F" are one number. */
export const normId = (v: string | null | undefined) =>
  (v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Typed number problems, or null when it fits the ID type. */
export function idNumberProblem(type: IdType, typed: string): string | null {
  const n = normId(typed);
  if (!n) return "Enter the number as printed on the card.";
  if (type.pattern && !type.pattern.test(n))
    return `That doesn't look like a ${type.label} number${type.example ? ` (for example ${type.example})` : ""}.`;
  return null;
}

/** Keep only the last four characters: the full number is never stored from the form. */
export const maskId = (v: string) => {
  const n = normId(v);
  return n.length <= 4 ? n : `${"•".repeat(Math.min(8, n.length - 4))}${n.slice(-4)}`;
};

/* ------------------------------------------------------------------ names */

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "shri", "smt", "kumari", "km", "prof"]);

function nameTokens(v: string | null | undefined): string[] {
  return (v ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !TITLES.has(t));
}

/**
 * Do two renderings of a person's name agree? Indian names in particular are
 * printed with initials ("R. Kumar" for "Ravi Kumar"), with or without the
 * father's name or surname, and in any order. `match`: same words, initials
 * allowed. `partial`: the shorter name's words all appear in the longer one.
 * `mismatch`: anything else.
 */
export function compareNames(
  a: string | null | undefined,
  b: string | null | undefined,
): "match" | "partial" | "mismatch" | "unknown" {
  const x = nameTokens(a);
  const y = nameTokens(b);
  if (!x.length || !y.length) return "unknown";
  // Names are written joined or split ("Madhumathi" / "Madhu Mathi"): the same
  // letters in the same order, or the same words in another order, are one name.
  if (x.join("") === y.join("") || [...x].sort().join("") === [...y].sort().join(""))
    return "match";
  const covers = (from: string[], into: string[]) => {
    const pool = [...into];
    for (const t of from) {
      const i = pool.findIndex(
        (p) =>
          p === t || (t.length === 1 && p.startsWith(t)) || (p.length === 1 && t.startsWith(p)),
      );
      if (i === -1) return false;
      pool.splice(i, 1);
    }
    return true;
  };
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!covers(short, long)) return "mismatch";
  if (short.length === long.length) return "match";
  // One word in common is not enough to call it the same person.
  return short.length >= 2 ? "partial" : "mismatch";
}

/* ----------------------------------------------------------------- checks */

export type CheckStatus = "pass" | "warn" | "fail";
export type DocCheck = { key: string; label: string; status: CheckStatus; detail: string };

/** What the candidate typed with the upload. */
export type Declared = {
  idType?: string | undefined;
  name?: string | undefined;
  /** Typed ID number — compared, then only `idMasked` is stored. */
  idNumber?: string | undefined;
  idMasked?: string | undefined;
  qualification?: string | undefined;
  institution?: string | undefined;
  year?: string | undefined;
  /** Workday-style education fields; `qualification` is built from degree and field. */
  level?: string | undefined;
  degree?: string | undefined;
  field?: string | undefined;
  university?: string | undefined;
  startYear?: string | undefined;
  mode?: string | undefined;
  grade?: string | undefined;
};

/** The parts of the extraction agent's reading these checks use. */
export type Reading = {
  document_kind?: string | null;
  holder_name?: string | null;
  id_number?: string | null;
  payslip_month?: string | null;
  period_iso?: string | null;
  document_date_iso?: string | null;
  institution?: string | null;
  qualification?: string | null;
  issue_date?: string | null;
  concerns?: string[] | null;
  parts?: Reading[] | null;
};

const lower = (v: string | null | undefined) => (v ?? "").toLowerCase();
const mentions = (hay: string | null | undefined, words: string[]) =>
  words.some((w) => lower(hay).includes(w));

/** Loose agreement for free text ("B.Tech" vs "Bachelor of Technology" is left to HR). */
function textAgrees(typed: string | undefined, read: string | null | undefined): boolean | null {
  const t = lower(typed).replace(/[^a-z0-9]/g, "");
  const r = lower(read).replace(/[^a-z0-9]/g, "");
  if (!t || !r) return null;
  return r.includes(t) || t.includes(r);
}

function nameCheck(
  key: string,
  label: string,
  a: string | null | undefined,
  b: string | null | undefined,
  what: string,
): DocCheck {
  const r = compareNames(a, b);
  if (r === "unknown")
    return { key, label, status: "warn", detail: `The ${what} could not be compared.` };
  if (r === "match") return { key, label, status: "pass", detail: `${a} matches ${b}.` };
  if (r === "partial")
    return { key, label, status: "warn", detail: `${a} and ${b} only partly match.` };
  return { key, label, status: "fail", detail: `${a} does not match ${b}.` };
}

/** "2026-11" from whatever month the reading carries. */
function monthOf(r: Reading): string | null {
  for (const v of [r.period_iso, r.document_date_iso, r.payslip_month]) {
    const m = /^(\d{4})-(\d{2})/.exec(v ?? "");
    if (m) return `${m[1]}-${m[2]}`;
  }
  return null;
}

const monthIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** Months a payslip file covers (a merged PDF of three slips covers three). */
export function payslipMonths(reading: Reading | null | undefined): string[] {
  if (!reading) return [];
  const parts = reading.parts?.length ? reading.parts : [reading];
  return [...new Set(parts.map(monthOf).filter((m): m is string => !!m))].sort();
}

/**
 * Do the payslips on file cover the last three months? Payroll runs late, so
 * the newest slip may be last month's; it may not be older than that.
 */
export function payslipCoverage(months: string[], today = new Date()) {
  const now = today.getUTCFullYear() * 12 + today.getUTCMonth();
  const have = new Set(months);
  const newest = [...have].sort().at(-1);
  const ym = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
  // Expected window: the three months ending with this month or last month,
  // whichever the newest slip reaches.
  const end = newest && monthIndex(newest) >= now ? now : now - 1;
  const expected = [end - 2, end - 1, end].map(ym);
  const missing = expected.filter((m) => !have.has(m));
  return {
    ok: missing.length === 0,
    expected,
    missing,
    have: [...have].sort(),
    label: (ms: string[]) => ms.map(monthName).join(", "),
  };
}

/**
 * The checks for one uploaded file. `reading` is null when the agent could not
 * read it (no key, unreadable scan) — the file then waits for HR with a note.
 */
export function checkDocument(input: {
  docType: string;
  declared: Declared | null;
  reading: Reading | null;
  candidateName: string | null;
  candidateEducation?: string | null;
  country?: string | null;
  today?: Date;
}): DocCheck[] {
  const { docType, declared: d, reading: r, candidateName } = input;
  const out: DocCheck[] = [];
  if (!r) {
    out.push({
      key: "read",
      label: "Read the document",
      status: "warn",
      detail: "The document could not be read automatically. HR will check it by eye.",
    });
    if (docType === "id_proof" && d?.name)
      out.push(nameCheck("name_record", "Name as on our records", d.name, candidateName, "name"));
    return out;
  }

  if (docType === "id_proof") {
    const type = d?.idType ? findIdType(input.country, d.idType) : null;
    if (type) {
      const kindOk = mentions(r.document_kind, type.kindWords);
      out.push({
        key: "kind",
        label: `Is a ${type.label}`,
        status: kindOk ? "pass" : "fail",
        detail: kindOk
          ? `Read as ${r.document_kind}.`
          : `This looks like ${r.document_kind ? `a ${r.document_kind}` : "something else"}, not a ${type.label}.`,
      });
    }
    if (d?.name) {
      out.push(nameCheck("name_typed", "Name as typed", r.holder_name, d.name, "name on the ID"));
      out.push(nameCheck("name_record", "Name as on our records", d.name, candidateName, "name"));
    } else
      out.push(
        nameCheck("name_record", "Name as on our records", r.holder_name, candidateName, "name"),
      );
    if (d?.idNumber) {
      const typed = normId(d.idNumber);
      const read = normId(r.id_number);
      // Masked prints (Aadhaar shows XXXX XXXX 1234) only reveal the last four.
      const masked = /X{4,}/.test((r.id_number ?? "").toUpperCase());
      const status: CheckStatus = !read
        ? "warn"
        : masked
          ? typed.endsWith(read.replace(/X/g, "").slice(-4))
            ? "pass"
            : "fail"
          : read === typed
            ? "pass"
            : "fail";
      out.push({
        key: "number",
        label: "Number as typed",
        status,
        detail: !read
          ? "The number could not be read from the card."
          : status === "pass"
            ? `Ends ${typed.slice(-4)}, as typed.`
            : `The card shows a number ending ${read.slice(-4)}; you typed one ending ${typed.slice(-4)}.`,
      });
    }
  }

  if (docType === "photo") {
    const isPhoto = mentions(r.document_kind, ["photo", "portrait", "face", "headshot"]);
    out.push({
      key: "kind",
      label: "Is a photograph of you",
      status: isPhoto ? "pass" : "fail",
      detail: isPhoto
        ? "A photograph."
        : `This looks like ${r.document_kind ? `a ${r.document_kind}` : "something else"}, not a photograph of your face.`,
    });
  }

  if (docType === "payslip") {
    const isSlip = mentions(r.document_kind, [
      "payslip",
      "pay slip",
      "salary slip",
      "pay stub",
      "salary statement",
    ]);
    out.push({
      key: "kind",
      label: "Is a payslip",
      status: isSlip ? "pass" : "fail",
      detail: isSlip
        ? `Read as ${r.document_kind}.`
        : `This looks like ${r.document_kind ? `a ${r.document_kind}` : "something else"}, not a payslip.`,
    });
    const names = (r.parts?.length ? r.parts : [r]).map((p) => p.holder_name).filter(Boolean);
    out.push(
      nameCheck(
        "name_record",
        "Name as on our records",
        names[0] ?? r.holder_name,
        candidateName,
        "employee name",
      ),
    );
    const months = payslipMonths(r);
    out.push({
      key: "months",
      label: "Months covered",
      status: months.length ? "pass" : "warn",
      detail: months.length
        ? months.map(monthName).join(", ")
        : "The pay month could not be read from this file.",
    });
  }

  if (docType === "education_certificate") {
    const isCert = mentions(r.document_kind, [
      "degree",
      "certificate",
      "marksheet",
      "mark sheet",
      "diploma",
      "transcript",
      "convocation",
    ]);
    out.push({
      key: "kind",
      label: "Is an education certificate",
      status: isCert ? "pass" : "fail",
      detail: isCert
        ? `Read as ${r.document_kind}.`
        : `This looks like ${r.document_kind ? `a ${r.document_kind}` : "something else"}, not a degree certificate or marksheet.`,
    });
    out.push(
      nameCheck("name_record", "Name as on our records", r.holder_name, candidateName, "name"),
    );
    const q = textAgrees(d?.qualification, r.qualification);
    if (d?.qualification)
      out.push({
        key: "qualification",
        label: "Qualification as typed",
        status: q === null ? "warn" : q ? "pass" : "warn",
        detail: r.qualification
          ? `Certificate says ${r.qualification}.`
          : "The qualification could not be read.",
      });
    const inst = textAgrees(d?.institution, r.institution);
    if (d?.institution)
      out.push({
        key: "institution",
        label: "Institution as typed",
        status: inst === null ? "warn" : inst ? "pass" : "fail",
        detail: r.institution
          ? `Certificate says ${r.institution}.`
          : "The institution could not be read.",
      });
    if (d?.year) {
      const printed = /(19|20)\d{2}/.exec(
        `${r.issue_date ?? ""} ${r.document_date_iso ?? ""} ${r.period_iso ?? ""}`,
      )?.[0];
      out.push({
        key: "year",
        label: "Year as typed",
        status: !printed ? "warn" : printed === d.year.trim() ? "pass" : "warn",
        detail: printed ? `Certificate is dated ${printed}.` : "No year could be read.",
      });
    }
    if (input.candidateEducation && (d?.qualification || r.qualification)) {
      const onCv = textAgrees(d?.qualification ?? r.qualification ?? "", input.candidateEducation);
      out.push({
        key: "cv",
        label: "Matches the CV",
        status: onCv ? "pass" : "warn",
        detail: onCv
          ? "The CV lists this qualification."
          : "The CV does not clearly list this qualification — HR will compare.",
      });
    }
  }

  for (const c of (r.concerns ?? []).slice(0, 4))
    out.push({ key: "concern", label: "Reviewer note", status: "warn", detail: c });
  return out;
}

/** Docs that need typed details on the upload page. */
export const NEEDS_DECLARATION = new Set(["id_proof", "education_certificate"]);

/* ---------------------------------------------------- declared experience and pay */

/** One job as the candidate declares it. Months are YYYY-MM; `to` null means current. */
export type ExperienceRow = {
  employer: string;
  designation: string;
  from: string;
  to: string | null;
};

/** Current pay as the candidate declares it (amounts in the organisation's currency). */
export type PayDeclared = {
  employer: string;
  monthlyGross: number;
  monthlyNet: number;
  annualCtc: number;
};

/** The pay & availability form, when the candidate filled it (annual figures). */
export type PayForm = { currentFixed: number | null; currentVariable: number | null };

/** A CV employment row (src/lib/career.ts). */
export type CvJob = { company: string; title: string; start: string | null; end: string | null };

const MONTH_RE = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;

const STOP = new Set([
  "pvt",
  "private",
  "ltd",
  "limited",
  "llp",
  "inc",
  "corp",
  "corporation",
  "co",
  "company",
  "technologies",
  "technology",
  "tech",
  "solutions",
  "services",
  "india",
  "the",
  "and",
  "of",
  "software",
  "systems",
  "global",
  "group",
]);

function companyTokens(v: string | null | undefined): string[] {
  return lower(v)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** "Infosys Ltd" and "Infosys Limited, Bengaluru" are one employer. */
export function sameEmployer(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = companyTokens(a);
  const y = companyTokens(b);
  if (!x.length || !y.length) return false;
  if (x.join("") === y.join("")) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((t) => long.includes(t));
}

const ym = (v: string | null | undefined): string | null => {
  const m = /^(\d{4})(?:-(\d{2}))?/.exec(v ?? "");
  return m ? `${m[1]}-${m[2] ?? "01"}` : null;
};
const months = (a: string, b: string) => monthIndex(b) - monthIndex(a);
const nowYm = (today: Date) =>
  `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}`;

/** Problems with the rows themselves, or null when they can be saved. */
export function experienceProblem(rows: ExperienceRow[], today = new Date()): string | null {
  if (!rows.length) return "Add at least one job, or tick that you have no work experience.";
  for (const r of rows) {
    if (!r.employer?.trim() || !r.designation?.trim())
      return "Each job needs the employer and your designation.";
    if (!MONTH_RE.test(r.from) || (r.to !== null && !MONTH_RE.test(r.to)))
      return `Enter the months you joined and left ${r.employer}.`;
    if (r.to !== null && r.to < r.from)
      return `${r.employer}: the leaving month is before joining.`;
    if (r.from > nowYm(today)) return `${r.employer}: the joining month is in the future.`;
  }
  if (rows.filter((r) => r.to === null).length > 1) return "Only one job can be your current one.";
  return null;
}

/**
 * Declared experience against the CV: every job on one should be on the other,
 * with dates that agree; overlaps and long gaps are pointed out for HR.
 */
export function checkExperience(
  rows: ExperienceRow[],
  cv: CvJob[] | null | undefined,
  today = new Date(),
): DocCheck[] {
  const out: DocCheck[] = [];
  const history = (cv ?? []).filter((j) => j.company?.trim());
  for (const r of rows) {
    const onCv = history.find((j) => sameEmployer(j.company, r.employer));
    if (!history.length) continue;
    if (!onCv) {
      out.push({
        key: "exp_not_on_cv",
        label: `${r.employer} on the CV`,
        status: "warn",
        detail: `${r.employer} is not on the CV we hold.`,
      });
      continue;
    }
    const cvFrom = ym(onCv.start);
    const cvTo = onCv.end && !/present|current|now/i.test(onCv.end) ? ym(onCv.end) : null;
    const fromOff = cvFrom ? Math.abs(months(cvFrom, r.from)) : 0;
    const toOff =
      cvTo && r.to
        ? Math.abs(months(cvTo, r.to))
        : (cvTo === null) !== (r.to === null) && onCv.end
          ? 99
          : 0;
    out.push({
      key: "exp_dates",
      label: `${r.employer} dates`,
      status: fromOff > 2 || toOff > 2 ? "warn" : "pass",
      detail:
        fromOff > 2 || toOff > 2
          ? `You entered ${r.from} to ${r.to ?? "now"}; the CV says ${onCv.start ?? "?"} to ${onCv.end ?? "now"}.`
          : `Matches the CV (${onCv.start ?? "?"} to ${onCv.end ?? "now"}).`,
    });
  }
  for (const j of history)
    if (!rows.some((r) => sameEmployer(j.company, r.employer)))
      out.push({
        key: "exp_missing",
        label: `${j.company} not entered`,
        status: "warn",
        detail: `The CV lists ${j.company}${j.start ? ` from ${j.start}` : ""}, which is not in the jobs entered.`,
      });

  const sorted = [...rows].sort((a, b) => a.from.localeCompare(b.from));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const prevEnd = prev.to ?? nowYm(today);
    if (cur.from < prevEnd && months(cur.from, prevEnd) > 1)
      out.push({
        key: "exp_overlap",
        label: "Overlapping jobs",
        status: "warn",
        detail: `${prev.employer} and ${cur.employer} overlap (${cur.from} to ${prevEnd}).`,
      });
    else if (months(prevEnd, cur.from) > 6)
      out.push({
        key: "exp_gap",
        label: "Gap between jobs",
        status: "warn",
        detail: `${months(prevEnd, cur.from)} months between ${prev.employer} and ${cur.employer}.`,
      });
  }
  return out;
}

/** Problems with the pay figures themselves, or null when they can be saved. */
export function payProblem(p: PayDeclared): string | null {
  if (!p.employer?.trim()) return "Enter the employer that pays you now.";
  for (const [k, v] of [
    ["monthly gross", p.monthlyGross],
    ["monthly take-home", p.monthlyNet],
    ["annual CTC", p.annualCtc],
  ] as const)
    if (!Number.isFinite(v) || v <= 0) return `Enter your ${k} as a number.`;
  if (p.monthlyNet > p.monthlyGross) return "Take-home pay cannot be more than gross pay.";
  if (p.monthlyGross * 12 > p.annualCtc * 1.25)
    return "Twelve months of gross pay come to well over the annual CTC — please check the figures.";
  return null;
}

const pct = (a: number, b: number) => Math.round((Math.abs(a - b) / b) * 100);

/** Declared pay against itself, the current job and the pay & availability form. */
export function checkPay(
  p: PayDeclared,
  form: PayForm | null,
  rows: ExperienceRow[] | null,
): DocCheck[] {
  const out: DocCheck[] = [];
  const current = rows?.find((r) => r.to === null);
  if (current && !sameEmployer(current.employer, p.employer))
    out.push({
      key: "pay_employer",
      label: "Pay employer",
      status: "warn",
      detail: `Pay is from ${p.employer}, but the current job entered is ${current.employer}.`,
    });
  const ratio = p.monthlyNet / p.monthlyGross;
  if (ratio < 0.5)
    out.push({
      key: "pay_net",
      label: "Take-home vs gross",
      status: "warn",
      detail: `Take-home is ${Math.round(ratio * 100)}% of gross — unusually low.`,
    });
  const formCtc = form ? (form.currentFixed ?? 0) + (form.currentVariable ?? 0) : 0;
  if (formCtc > 0) {
    const off = pct(p.annualCtc, formCtc);
    out.push({
      key: "pay_form",
      label: "Matches the pay form",
      status: off > 10 ? "warn" : "pass",
      detail:
        off > 10
          ? `Annual CTC ${p.annualCtc} here, ${formCtc} on the pay & availability form (${off}% apart).`
          : `Agrees with the pay & availability form (${formCtc}).`,
    });
  }
  return out;
}

/**
 * Documents against what the candidate declared: a payslip's gross and
 * employer, an experience letter's employer and dates.
 */
export function checkAgainstDeclaration(input: {
  docType: string;
  reading:
    | (Reading & {
        employer?: string | null;
        monthly_fixed_gross?: number | null;
        gross_pay?: number | null;
        employed_from_iso?: string | null;
        employed_to_iso?: string | null;
      })
    | null;
  experience: ExperienceRow[] | null;
  pay: PayDeclared | null;
}): DocCheck[] {
  const r = input.reading;
  if (!r) return [];
  const out: DocCheck[] = [];
  if (input.docType === "payslip" && input.pay) {
    if (r.employer)
      out.push({
        key: "decl_employer",
        label: "Employer as declared",
        status: sameEmployer(r.employer, input.pay.employer) ? "pass" : "fail",
        detail: `Payslip is from ${r.employer}; you declared ${input.pay.employer}.`,
      });
    const gross = r.monthly_fixed_gross ?? r.gross_pay ?? null;
    if (gross && gross > 0) {
      const off = pct(gross, input.pay.monthlyGross);
      out.push({
        key: "decl_gross",
        label: "Gross pay as declared",
        status: off <= 5 ? "pass" : off <= 15 ? "warn" : "fail",
        detail: `Payslip gross ${gross}; you declared ${input.pay.monthlyGross} (${off}% apart).`,
      });
    }
  }
  if (input.docType === "experience_letter" && input.experience?.length) {
    const job = input.experience.find((j) => sameEmployer(j.employer, r.employer));
    out.push({
      key: "decl_employer",
      label: "Employer as declared",
      status: job ? "pass" : r.employer ? "fail" : "warn",
      detail: job
        ? `Letter is from ${r.employer}.`
        : r.employer
          ? `The letter is from ${r.employer}, which is not in the jobs you entered.`
          : "The employer could not be read from the letter.",
    });
    if (job) {
      const from = ym(r.employed_from_iso);
      const to = ym(r.employed_to_iso);
      const off = Math.max(
        from ? Math.abs(months(from, job.from)) : 0,
        to && job.to ? Math.abs(months(to, job.to)) : 0,
      );
      if (from || to)
        out.push({
          key: "decl_dates",
          label: "Dates as declared",
          status: off <= 1 ? "pass" : off <= 3 ? "warn" : "fail",
          detail: `Letter says ${from ?? "?"} to ${to ?? "?"}; you entered ${job.from} to ${job.to ?? "now"}.`,
        });
    }
  }
  return out;
}

/** The consent text the candidate agrees to; bump the version when it changes. */
export const CONSENT_VERSION = "2026-12-12";
export const consentText = (org: string) =>
  `I agree that ${org} may collect the documents and details I give here, read them with automated tools, and verify them — including with my past employers and the issuing authorities — to decide on and prepare my offer and joining. I confirm what I enter and upload is true and complete.`;

/* ------------------------------------------------------- education choices */

export type EducationLevel = { key: string; label: string; degrees: string[] };

/** Workday-style choices for the highest qualification (India-first, works elsewhere). */
export const EDUCATION_LEVELS: EducationLevel[] = [
  {
    key: "secondary",
    label: "10th / Secondary",
    degrees: ["SSLC", "CBSE Class 10", "ICSE", "State Board Class 10", "Other"],
  },
  {
    key: "higher_secondary",
    label: "12th / Higher secondary",
    degrees: ["HSC", "CBSE Class 12", "ISC", "State Board Class 12", "Other"],
  },
  {
    key: "diploma",
    label: "Diploma",
    degrees: ["Diploma in Engineering", "Polytechnic Diploma", "Advanced Diploma", "Other"],
  },
  {
    key: "bachelor",
    label: "Bachelor's degree",
    degrees: [
      "B.Tech",
      "B.E.",
      "B.Sc",
      "B.Com",
      "B.A.",
      "BBA",
      "BCA",
      "B.Arch",
      "B.Des",
      "B.Pharm",
      "MBBS",
      "LLB",
      "Other",
    ],
  },
  {
    key: "master",
    label: "Master's degree",
    degrees: [
      "M.Tech",
      "M.E.",
      "M.Sc",
      "M.Com",
      "M.A.",
      "MBA",
      "PGDM",
      "MCA",
      "M.Des",
      "M.Pharm",
      "LLM",
      "MS",
      "Other",
    ],
  },
  { key: "doctorate", label: "Doctorate", degrees: ["PhD", "DBA", "MD", "Other"] },
];

export const FIELDS_OF_STUDY = [
  "Computer Science",
  "Information Technology",
  "Electronics and Communication",
  "Electrical",
  "Mechanical",
  "Civil",
  "Chemical",
  "Mathematics",
  "Physics",
  "Statistics",
  "Data Science",
  "Commerce",
  "Accounting and Finance",
  "Economics",
  "Business Administration",
  "Marketing",
  "Human Resources",
  "Law",
  "Medicine",
  "Pharmacy",
  "Design",
  "Arts and Humanities",
  "Other",
];

export const STUDY_MODES = ["Full-time", "Part-time", "Distance / online"];

/** Loose agreement of two free-text values (exported for the declaration check). */
export function lowerAgree(a: string, b: string): boolean {
  return textAgrees(a, b) === true;
}

/** The candidate's signed declaration at Submit; bump the version when it changes. */
export const ATTESTATION_VERSION = "2026-12-12";
export const attestationText = (org: string) =>
  `I declare that the education, experience, pay and identity details I have given are true and complete. I understand that ${org} will verify them, and that if the documents I provide after accepting the offer do not support them, the offer may be withdrawn or my employment ended.`;
