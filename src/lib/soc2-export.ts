import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import type { Soc2ControlStatus, Soc2Controls } from "@/lib/soc2-controls";

/**
 * The SOC 2 control description as a PDF, built in the browser from the same
 * parsed document the page shows (docs/security/soc2-controls.md).
 */

type RGB = [number, number, number];
const INK: RGB = [17, 17, 20];
const MUTED: RGB = [110, 110, 120];
const VIOLET: RGB = [88, 77, 255];
const LINE: RGB = [226, 226, 232];

const STATUS_PDF: Record<Soc2ControlStatus, { fill: RGB; text: RGB }> = {
  Implemented: { fill: [230, 248, 240], text: [12, 110, 76] },
  "Partially implemented": { fill: [255, 245, 225], text: [150, 96, 10] },
  Planned: { fill: [242, 242, 245], text: [80, 80, 90] },
};

/** jsPDF's built-in fonts cover WinAnsi only; drop markdown and swap glyphs they cannot draw. */
function plain(t: string) {
  return t
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s*↔\s*/g, " to ")
    .replace(/[→←]/g, "-")
    .replace(/[≤]/g, "<=")
    .replace(/[≥]/g, ">=")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');
}

const finalY = (doc: jsPDF, fallback: number) =>
  (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? fallback;

export function buildSoc2Pdf(d: Soc2Controls) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 48;
  const textWidth = width - margin * 2;
  const bottom = height - 56;
  let y = 0;

  const ensure = (needed: number) => {
    if (y + needed > bottom) {
      doc.addPage();
      y = 56;
    }
  };

  const heading = (text: string, size = 14) => {
    ensure(size + 30);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(size);
    doc.setTextColor(...INK);
    doc.text(plain(text), margin, y);
    y += size + 8;
  };

  const paragraph = (text: string, indent = 0) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    const lines = doc.splitTextToSize(plain(text), textWidth - indent) as string[];
    for (const line of lines) {
      ensure(14);
      doc.text(line, margin + indent, y);
      y += 13;
    }
    y += 6;
  };

  const markdown = (body: string) => {
    for (const block of body.split(/\n{2,}/)) {
      for (const line of block.split("\n")) {
        const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
        if (bullet) {
          ensure(14);
          doc.setFont("helvetica", "normal");
          doc.setFontSize(10);
          doc.text("-", margin + 4, y);
          paragraph(bullet[1]!, 14);
          y -= 4;
        } else if (line.trim()) {
          paragraph(line);
        }
      }
      y += 4;
    }
  };

  // Cover band.
  doc.setFillColor(...INK);
  doc.rect(0, 0, width, 112, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(plain(d.meta.system), margin, 40);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.text(plain(d.title), margin, 68);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(plain(d.meta.classification), margin, 90);

  autoTable(doc, {
    startY: 136,
    body: [
      ["System", d.meta.system],
      ["Service organisation", d.meta.serviceOrganisation],
      ["Trust Services Criteria", d.meta.criteria],
      ["Document version", d.meta.version],
      ["Last reviewed", d.meta.lastReviewed],
      ["Next review", d.meta.nextReview],
      [
        "Control status",
        `${d.counts.total} controls: ${d.counts.Implemented} implemented, ${d.counts["Partially implemented"]} partially implemented, ${d.counts.Planned} planned`,
      ],
    ].map(([k, v]) => [k!, plain(v!)]),
    theme: "grid",
    styles: { font: "helvetica", fontSize: 9.5, cellPadding: 6, textColor: INK, lineColor: LINE },
    columnStyles: { 0: { cellWidth: 150, fontStyle: "bold", fillColor: [246, 246, 250] } },
    margin: { left: margin, right: margin },
  });
  y = finalY(doc, 136) + 30;

  for (const n of d.narrative) {
    heading(n.heading);
    markdown(n.body);
    y += 6;
  }

  for (const c of d.criteria) {
    doc.addPage();
    y = 60;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...VIOLET);
    doc.text(`${c.category.toUpperCase()}  ·  ${c.code}`, margin, y);
    y += 18;
    heading(`${c.code} ${c.name}`, 16);

    for (const ctl of c.controls) {
      autoTable(doc, {
        startY: y,
        head: [
          [
            { content: plain(`${ctl.id}  ${ctl.title}`), styles: { halign: "left" } },
            { content: ctl.status, styles: { halign: "right" } },
          ],
        ],
        body: [
          ["Criteria", ctl.criteria.join(", ")],
          ["Control", plain(ctl.statement)],
          ["Implementation", plain(ctl.implementation)],
          ["Evidence", plain(ctl.evidence)],
          ["Owner", plain(ctl.owner ?? "Not yet assigned")],
          ["Status", ctl.status],
        ],
        theme: "grid",
        rowPageBreak: "avoid",
        styles: {
          font: "helvetica",
          fontSize: 9,
          cellPadding: 5,
          textColor: INK,
          lineColor: LINE,
          valign: "top",
        },
        headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: "bold" },
        columnStyles: { 0: { cellWidth: 100, fontStyle: "bold", textColor: MUTED } },
        margin: { left: margin, right: margin },
        didParseCell: (cell) => {
          if (cell.section === "body" && cell.row.index === 5 && cell.column.index === 1) {
            const tone = STATUS_PDF[ctl.status];
            cell.cell.styles.fillColor = tone.fill;
            cell.cell.styles.textColor = tone.text;
            cell.cell.styles.fontStyle = "bold";
          }
        },
      });
      y = finalY(doc, y) + 16;
    }
  }

  if (d.exceptions.length) {
    doc.addPage();
    y = 60;
    heading("Exceptions and remediation", 16);
    paragraph(
      "Controls that are partially implemented or planned, the exception an auditor would note, and the planned remediation.",
    );
    autoTable(doc, {
      startY: y,
      head: [["Ref", "Control", "Exception", "Planned remediation"]],
      body: d.exceptions.map((e) => [e.ref, e.controls, plain(e.exception), plain(e.remediation)]),
      theme: "grid",
      rowPageBreak: "avoid",
      styles: {
        font: "helvetica",
        fontSize: 9,
        cellPadding: 5,
        textColor: INK,
        lineColor: LINE,
        valign: "top",
      },
      headStyles: { fillColor: VIOLET, textColor: [255, 255, 255], fontStyle: "bold" },
      columnStyles: { 0: { cellWidth: 38 }, 1: { cellWidth: 70 } },
      margin: { left: margin, right: margin },
    });
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(140, 140, 150);
    doc.text(
      plain(
        `${d.meta.document} v${d.meta.version}  ·  ${d.meta.classification}  ·  Page ${i} of ${pages}`,
      ),
      margin,
      height - 34,
    );
    doc.text("© Copyright 2026 Yavar AI. All rights reserved.", margin, height - 22);
  }

  return doc;
}

export function downloadSoc2Pdf(d: Soc2Controls) {
  buildSoc2Pdf(d).save(
    `scout-soc2-control-description-v${d.meta.version}-${d.meta.lastReviewed}.pdf`,
  );
}
