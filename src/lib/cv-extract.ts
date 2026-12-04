/**
 * Browser-side resume text extraction for bulk CV upload.
 * PDF via pdf.js, DOCX via mammoth, everything else read as plain text.
 * All imports are dynamic so nothing touches the SSR bundle.
 * Hidden text (white on white, tiny, invisible, hidden Word runs) is removed and
 * replaced by one marker line — see src/lib/document-hidden-text.ts. The server
 * re-checks what it receives (tripwire); this keeps honest uploads clean.
 */
export async function extractResumeText(file: File): Promise<string> {
  const name = file.name.toLowerCase();

  if (name.endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    // Vite bundles the pdf.js worker for us; a worker *port* is the only
    // reliable wiring in both dev and the built worker runtime.
    const PdfWorker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?worker")).default;
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker() as unknown as Worker;
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;

    const { pdfVisibleText, withHiddenMarker } = await import("./document-hidden-text");
    const { text: visible, hidden } = await pdfVisibleText(
      doc,
      pdfjs.OPS as Record<string, number>,
      "\n\n",
    );
    const text = visible.trim();
    if (text.length < 20) {
      throw new Error(
        "This PDF has no selectable text (it looks like a scan or image). Export a text PDF or upload the DOCX.",
      );
    }
    return withHiddenMarker(text, hidden);
  }

  if (name.endsWith(".docx")) {
    const mammoth = await import("mammoth/mammoth.browser");
    const buf = await file.arrayBuffer();
    const { value } = await mammoth.extractRawText({ arrayBuffer: buf });
    let text = value.trim();
    if (text.length < 20) throw new Error("No readable text found in this Word file");
    // Hidden Word runs: find them in the document XML and cut them out of the text.
    const { unzipSync, strFromU8 } = await import("fflate");
    const { stripHiddenDocxRuns, withHiddenMarker } = await import("./document-hidden-text");
    const xml = unzipSync(new Uint8Array(buf))["word/document.xml"];
    const { hidden } = xml ? stripHiddenDocxRuns(strFromU8(xml)) : { hidden: [] };
    for (const h of hidden) if (h.trim().length >= 4) text = text.split(h).join(" ");
    return withHiddenMarker(text.replace(/[ \t]+/g, " ").trim(), hidden);
  }

  if (name.endsWith(".doc")) {
    throw new Error("Legacy .doc is not readable — save as .docx or PDF");
  }

  const plain = (await file.text()).trim();
  if (plain.length < 20) throw new Error("File is empty or unreadable");
  return plain;
}

/** Proportionally rescale weights so they total exactly `target` (100 by default). */
export function balanceWeights<T extends Record<string, number>>(w: T, target = 100): T {
  const keys = Object.keys(w) as (keyof T)[];
  if (keys.length === 0) return w;
  const total = keys.reduce((s, k) => s + (w[k] as number), 0);
  const budget = Math.max(0, Math.round(target));
  // Largest remainder: floor every share, then hand the leftover points to the
  // biggest fractions. Sums exactly to the budget and never goes negative.
  const exact = keys.map((k) =>
    total === 0 ? budget / keys.length : ((w[k] as number) * budget) / total,
  );
  const scaled = exact.map(Math.floor);
  let left = budget - scaled.reduce((s, n) => s + n, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let j = 0; left > 0; j++, left--) {
    const i = order[j % order.length]![1];
    scaled[i] = scaled[i]! + 1;
  }
  const out = { ...w };
  keys.forEach((k, i) => {
    (out[k] as number) = scaled[i]!;
  });
  return out;
}
