/**
 * CV templates: the layout facts a Word sample carries that its plain text
 * loses — the profile table (label / value rows, e.g. "Name:", "Visa Status:"),
 * the label-cell shading, a heading colour, and the page header / footer
 * notices. Read straight from the document XML, no AI involved, so colours
 * and rows are the document's own. Pure (strings in, data out) so it runs in
 * the browser editor and in tests.
 */

export type ProfileRow = {
  label: string;
  /** Text the sample already carries in the value cell — kept verbatim. */
  value: string | null;
};

export type DocxLayout = {
  profileTable: ProfileRow[];
  /** Label-cell shading of the profile table, `#rrggbb`. */
  tableFill: string | null;
  /** Colour used on section-heading runs, `#rrggbb`. */
  headingColor: string | null;
  headerNote: string | null;
  footerNote: string | null;
};

export type DocxParts = {
  document: string;
  headers?: string[];
  footers?: string[];
};

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(s: string) {
  return s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** Visible text of one paragraph (hidden runs skipped). */
function paraText(p: string): string {
  let out = "";
  for (const r of p.match(/<w:r[ >][\s\S]*?<\/w:r>/g) ?? []) {
    if (/<w:vanish\s*\/>/.test(r)) continue;
    for (const t of r.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? []) {
      if (t === "<w:tab/>") out += " ";
      else if (t === "<w:br/>") out += "\n";
      else out += decode(t.replace(/<[^>]+>/g, ""));
    }
  }
  return out.replace(/[ \t\u00a0]+/g, " ").trim();
}

function paragraphs(xml: string): string[] {
  return xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
}

function cellText(cell: string): string {
  return paragraphs(cell).map(paraText).filter(Boolean).join("\n").trim();
}

const hex = (v: string | undefined | null) =>
  v && /^[0-9a-fA-F]{6}$/.test(v) ? `#${v.toLowerCase()}` : null;

/** Near-white, near-black and greys are not brand colours. */
function isBrandish(c: string): boolean {
  const n = parseInt(c.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return Math.max(r, g, b) - Math.min(r, g, b) > 24;
}

function topLevelTables(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  const re = /<w:tbl>|<\/w:tbl>/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[0] === "<w:tbl>") {
      if (depth === 0) start = m.index;
      depth += 1;
    } else {
      depth -= 1;
      if (depth === 0 && start >= 0) out.push(body.slice(start, m.index + 8));
    }
  }
  return out;
}

function readProfileTable(document: string): Pick<DocxLayout, "profileTable" | "tableFill"> {
  for (const tbl of topLevelTables(document)) {
    const rows = tbl.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? [];
    const parsed: ProfileRow[] = [];
    let fill: string | null = null;
    for (const row of rows) {
      const cells = row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? [];
      if (cells.length !== 2) continue;
      const label = cellText(cells[0]!)
        .replace(/\s*:\s*$/, "")
        .replace(/\s+/g, " ");
      if (!label || label.length > 60) continue;
      const value = cellText(cells[1]!);
      parsed.push({ label, value: value ? value.slice(0, 300) : null });
      fill ??= hex(/<w:shd\b[^>]*w:fill="([0-9a-fA-F]{6})"/.exec(cells[0]!)?.[1]);
    }
    // A label/value table: at least three two-column rows, most rows of the table.
    if (parsed.length >= 3 && parsed.length >= rows.length * 0.6)
      return { profileTable: parsed.slice(0, 14), tableFill: fill };
  }
  return { profileTable: [], tableFill: null };
}

/** The most-used brand colour on short, bold or heading-styled paragraphs. */
function readHeadingColor(document: string): string | null {
  const counts = new Map<string, number>();
  for (const p of paragraphs(document)) {
    const text = paraText(p);
    if (!text || text.length > 60) continue;
    const heading = /<w:pStyle w:val="(?:Heading|Title)/i.test(p) || /<w:b\s*\/>/.test(p);
    if (!heading) continue;
    for (const m of p.matchAll(/<w:color w:val="([0-9a-fA-F]{6})"/g)) {
      const c = hex(m[1]);
      if (c && isBrandish(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  let best: string | null = null;
  for (const [c, n] of counts) if (!best || n > counts.get(best)!) best = c;
  return best && counts.get(best)! >= 2 ? best : null;
}

function note(parts: string[] | undefined): string | null {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const xml of parts ?? [])
    for (const p of paragraphs(xml)) {
      const t = paraText(p);
      if (t && !seen.has(t) && !/^page \d+|^\d+$/i.test(t)) {
        seen.add(t);
        lines.push(t);
      }
    }
  const text = lines.join("\n").trim();
  return text ? text.slice(0, 2000) : null;
}

export function readDocxLayout(parts: DocxParts): DocxLayout {
  const body = parts.document.slice(Math.max(0, parts.document.indexOf("<w:body")));
  return {
    ...readProfileTable(body),
    headingColor: readHeadingColor(body),
    headerNote: note(parts.headers),
    footerNote: note(parts.footers),
  };
}

/** Browser/Bun helper: unzip a .docx and read its layout. */
export async function readDocxLayoutFromFile(buf: ArrayBuffer): Promise<DocxLayout> {
  const { unzipSync, strFromU8 } = await import("fflate");
  const files = unzipSync(new Uint8Array(buf), {
    filter: (f) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f.name),
  });
  const pick = (re: RegExp) =>
    Object.keys(files)
      .filter((k) => re.test(k))
      .sort()
      .map((k) => strFromU8(files[k]!));
  return readDocxLayout({
    document: files["word/document.xml"] ? strFromU8(files["word/document.xml"]) : "",
    headers: pick(/^word\/header\d*\.xml$/),
    footers: pick(/^word\/footer\d*\.xml$/),
  });
}
