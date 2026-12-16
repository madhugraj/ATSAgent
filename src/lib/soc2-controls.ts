/**
 * SOC 2 control description, for Platform → SOC 2 controls (/platform-soc2).
 * The one source is docs/security/soc2-controls.md, the auditor-facing
 * document: the page and its PDF show that document as it stands in the
 * deployed build, so the two never drift. Pure parsing only — the document
 * itself is read on the server (src/server/soc2-controls.server.ts) and
 * returned to platform super admins only.
 *
 * docs/security/soc2-status.md is the internal engineering note and is not
 * shown here.
 */

export const SOC2_STATUSES = ["Implemented", "Partially implemented", "Planned"] as const;
export type Soc2ControlStatus = (typeof SOC2_STATUSES)[number];

export type Soc2Meta = {
  system: string;
  serviceOrganisation: string;
  document: string;
  version: string;
  lastReviewed: string;
  nextReview: string;
  classification: string;
  criteria: string;
};

export type Soc2Narrative = {
  /** Stable anchor id from the heading ("Scope and boundaries" → "scope-and-boundaries"). */
  id: string;
  heading: string;
  /** Body as markdown, soft-wrapped lines joined. */
  body: string;
};

export type Soc2Control = {
  id: string;
  title: string;
  /** Trust Services Criteria points this control addresses, e.g. ["CC6.1", "CC6.3"]. */
  criteria: string[];
  statement: string;
  implementation: string;
  evidence: string;
  /** Owner role, or null when the document names none. */
  owner: string | null;
  status: Soc2ControlStatus;
};

export type Soc2Criterion = {
  /** "CC1" … "CC9", "A1", "C1". */
  code: string;
  name: string;
  category: "Security" | "Availability" | "Confidentiality";
  id: string;
  controls: Soc2Control[];
};

export type Soc2Exception = {
  ref: string;
  controls: string;
  exception: string;
  remediation: string;
};

export type Soc2Controls = {
  meta: Soc2Meta;
  title: string;
  narrative: Soc2Narrative[];
  criteria: Soc2Criterion[];
  exceptions: Soc2Exception[];
  counts: Record<Soc2ControlStatus, number> & { total: number };
};

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isListItem = (l: string) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l);
const isHeading = (l: string) => /^\s*#{1,6}\s/.test(l);
const isRule = (l: string) => /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l);

/**
 * Join the hard line breaks a markdown file wraps its paragraphs and list
 * items with, so they read as running text; tables, headings, rules, list
 * starts and blank lines keep their own lines.
 */
export function unwrapMarkdown(text: string): string {
  const out: string[] = [];
  let joinable = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const plain =
      line.trim() !== "" &&
      !isTableRow(line) &&
      !isListItem(line) &&
      !isHeading(line) &&
      !isRule(line);
    if (plain && joinable && out.length) {
      out[out.length - 1] = `${out[out.length - 1]} ${line.trim()}`;
      continue;
    }
    out.push(line);
    joinable = plain || isListItem(line);
  }
  return out.join("\n").trim();
}

export function anchorId(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const META_KEYS: Record<string, keyof Soc2Meta> = {
  system: "system",
  service_organisation: "serviceOrganisation",
  document: "document",
  version: "version",
  last_reviewed: "lastReviewed",
  next_review: "nextReview",
  classification: "classification",
  criteria: "criteria",
};

function parseFrontMatter(text: string): { meta: Soc2Meta; rest: string } {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error("SOC 2 controls document has no front matter");
  const meta: Partial<Soc2Meta> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const key = META_KEYS[kv[1]!];
    if (key) meta[key] = kv[2]!.replace(/^["']|["']$/g, "").trim();
  }
  for (const key of Object.values(META_KEYS)) {
    if (!meta[key]) throw new Error(`SOC 2 controls document is missing ${key}`);
  }
  return { meta: meta as Soc2Meta, rest: text.slice(m[0].length) };
}

/** Split text into [heading, body] blocks at headings of exactly `level` hashes. */
function splitAt(text: string, level: number): { lead: string; blocks: [string, string][] } {
  const marker = new RegExp(`^${"#".repeat(level)}\\s+(.+?)\\s*$`);
  const lead: string[] = [];
  const blocks: [string, string[]][] = [];
  for (const line of text.split("\n")) {
    const h = marker.exec(line);
    if (h) blocks.push([h[1]!, []]);
    else if (blocks.length) blocks[blocks.length - 1]![1].push(line);
    else lead.push(line);
  }
  return { lead: lead.join("\n"), blocks: blocks.map(([h, b]) => [h, b.join("\n")]) };
}

type FieldKey = "criteria" | "statement" | "implementation" | "evidence" | "owner" | "status";

const FIELD_KEYS: Record<string, FieldKey> = {
  Criteria: "criteria",
  Control: "statement",
  Implementation: "implementation",
  Evidence: "evidence",
  Owner: "owner",
  Status: "status",
};

function parseControl(heading: string, body: string): Soc2Control {
  const h = /^([A-Z]+\d+-\d+)\s+(.+)$/.exec(heading);
  if (!h) throw new Error(`SOC 2 control heading "${heading}" has no control ID`);
  const fields: Partial<Record<FieldKey, string>> = {};
  let current: FieldKey | null = null;
  for (const line of body.split("\n")) {
    const f = /^-\s+\*\*([A-Za-z]+):\*\*\s*(.*)$/.exec(line);
    if (f) {
      const key = FIELD_KEYS[f[1]!];
      if (!key) throw new Error(`SOC 2 control ${h[1]} has an unknown field "${f[1]}"`);
      current = key;
      fields[key] = f[2]!.trim();
    } else if (current && /^\s+\S/.test(line)) {
      fields[current] = `${fields[current]} ${line.trim()}`;
    } else if (line.trim()) {
      current = null;
    }
  }
  const id = h[1]!;
  for (const key of ["criteria", "statement", "implementation", "evidence", "status"] as const) {
    if (!fields[key]) throw new Error(`SOC 2 control ${id} is missing ${key}`);
  }
  const status = fields.status as Soc2ControlStatus;
  if (!SOC2_STATUSES.includes(status)) {
    throw new Error(`SOC 2 control ${id} has an unknown status "${fields.status}"`);
  }
  return {
    id,
    title: h[2]!,
    criteria: fields
      .criteria!.split(",")
      .map((c) => c.trim())
      .filter(Boolean),
    statement: fields.statement!,
    implementation: fields.implementation!,
    evidence: fields.evidence!,
    owner: fields.owner ?? null,
    status,
  };
}

function parseExceptions(body: string): Soc2Exception[] {
  const rows = body
    .split("\n")
    .filter(isTableRow)
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim()),
    );
  return rows
    .slice(1)
    .filter((r) => !r.every((c) => /^:?-+:?$/.test(c)))
    .map(([ref = "", controls = "", exception = "", remediation = ""]) => ({
      ref,
      controls,
      exception,
      remediation,
    }));
}

function category(code: string): Soc2Criterion["category"] {
  if (code.startsWith("A")) return "Availability";
  if (code.startsWith("C") && !code.startsWith("CC")) return "Confidentiality";
  return "Security";
}

export function parseSoc2Controls(markdown: string): Soc2Controls {
  const { meta, rest } = parseFrontMatter(markdown.replace(/\r\n?/g, "\n"));
  const top = splitAt(rest, 2);
  const title = /^#\s+(.+)$/m.exec(top.lead)?.[1]?.trim() ?? meta.document;

  const narrative: Soc2Narrative[] = [];
  const criteria: Soc2Criterion[] = [];
  let exceptions: Soc2Exception[] = [];

  for (const [heading, body] of top.blocks) {
    const c = /^((?:CC|A|C)\d+)\s+(.+)$/.exec(heading);
    if (c) {
      const code = c[1]!;
      criteria.push({
        code,
        name: c[2]!,
        category: category(code),
        id: anchorId(code),
        controls: splitAt(body, 3).blocks.map(([h, b]) => parseControl(h, b)),
      });
    } else if (/^exceptions/i.test(heading)) {
      exceptions = parseExceptions(body);
    } else {
      narrative.push({ id: anchorId(heading), heading, body: unwrapMarkdown(body) });
    }
  }

  const counts = { Implemented: 0, "Partially implemented": 0, Planned: 0, total: 0 };
  for (const cr of criteria) {
    for (const ctl of cr.controls) {
      counts[ctl.status] += 1;
      counts.total += 1;
    }
  }

  return { meta, title, narrative, criteria, exceptions, counts };
}
