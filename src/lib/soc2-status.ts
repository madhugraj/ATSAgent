/**
 * SOC 2 status, for Platform → SOC 2 status (/platform-soc2). The one source is
 * docs/security/soc2-status.md: the page shows that document as it stands in the
 * deployed build, split into its numbered sections, so the two never drift.
 * Pure parsing only — the document itself is read on the server
 * (src/server/soc2-status.server.ts) and returned to platform super admins only.
 */

export type Soc2Section = {
  /** Stable anchor id from the heading ("1. Data at rest" → "data-at-rest"). */
  id: string;
  heading: string;
  /** Section body as markdown, soft-wrapped lines joined. */
  body: string;
};

export type Soc2Status = {
  title: string;
  /** Date of the document's "Last checked:" line (YYYY-MM-DD), if it has one. */
  lastChecked: string | null;
  /** Everything between the title and the first section, as markdown. */
  intro: string;
  sections: Soc2Section[];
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

export function sectionId(heading: string): string {
  return (
    heading
      .replace(/^\s*\d+[.)]\s*/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

export function parseSoc2Status(markdown: string): Soc2Status {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let title = "SOC 2 status";
  const intro: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  for (const line of lines) {
    const h1 = /^#\s+(.+)$/.exec(line);
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h1 && !sections.length && !intro.some((l) => l.trim())) title = h1[1]!.trim();
    else if (h2) sections.push({ heading: h2[1]!.trim(), lines: [] });
    else (sections.length ? sections[sections.length - 1]!.lines : intro).push(line);
  }
  const checked = /^Last checked:\s*(\d{4}-\d{2}-\d{2})/m.exec(markdown);
  const seen = new Map<string, number>();
  return {
    title,
    lastChecked: checked ? checked[1]! : null,
    intro: unwrapMarkdown(intro.join("\n")),
    sections: sections.map((s) => {
      const base = sectionId(s.heading);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return {
        id: n === 1 ? base : `${base}-${n}`,
        heading: s.heading,
        body: unwrapMarkdown(s.lines.join("\n")),
      };
    }),
  };
}
