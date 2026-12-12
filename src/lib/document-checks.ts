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
