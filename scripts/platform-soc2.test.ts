/**
 * Platform → SOC 2 controls (/platform-soc2): the page shows the auditor-facing
 * control description, docs/security/soc2-controls.md, organised by Trust
 * Services Criteria, to platform super admins only, and the document never
 * ships in the browser bundle. docs/security/soc2-status.md is the internal
 * engineering note and is not shown.
 * Run: bun test scripts/platform-soc2.test.ts
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AgentMarkdown } from "../src/components/AgentMarkdown";
import { NAV_GROUPS } from "../src/components/nav-config";
import { NAV_EXEMPT_PREFIXES } from "../src/lib/capabilities";
import {
  anchorId,
  parseSoc2Controls,
  SOC2_STATUSES,
  unwrapMarkdown,
} from "../src/lib/soc2-controls";
import { buildSoc2Pdf } from "../src/lib/soc2-export";
import { MANUAL_SECTIONS } from "../src/lib/user-manual";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DOC = read("docs/security/soc2-controls.md");
const d = parseSoc2Controls(DOC);
const controls = d.criteria.flatMap((c) => c.controls);

describe("SOC 2 control description", () => {
  test("the header carries system, version and review dates", () => {
    expect(d.title).toBe("SOC 2 Control Description");
    expect(d.meta.system).toBe("Scout by Yavar AI");
    expect(d.meta.version).toMatch(/^\d+\.\d+$/);
    expect(d.meta.lastReviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(d.meta.nextReview > d.meta.lastReviewed).toBe(true);
    expect(d.meta.classification).toContain("Confidential");
  });

  test("it has a system description, scope and status definitions", () => {
    expect(d.narrative.map((n) => n.id)).toEqual([
      "system-description",
      "scope-and-boundaries",
      "status-definitions",
    ]);
  });

  test("it covers the Security common criteria CC1 to CC9, then A1 and C1", () => {
    expect(d.criteria.map((c) => c.code)).toEqual([
      "CC1",
      "CC2",
      "CC3",
      "CC4",
      "CC5",
      "CC6",
      "CC7",
      "CC8",
      "CC9",
      "A1",
      "C1",
    ]);
    expect(d.criteria.find((c) => c.code === "A1")!.category).toBe("Availability");
    expect(d.criteria.find((c) => c.code === "C1")!.category).toBe("Confidentiality");
    for (const c of d.criteria) expect(c.controls.length).toBeGreaterThan(0);
  });

  test("every control is complete, uniquely numbered under its criterion, with a known status", () => {
    const ids = controls.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const cr of d.criteria) {
      for (const c of cr.controls) {
        expect(c.id.startsWith(`${cr.code}-`)).toBe(true);
        expect(SOC2_STATUSES).toContain(c.status);
        expect(c.criteria.length).toBeGreaterThan(0);
        for (const p of c.criteria) expect(p).toMatch(/^(CC\d|A1|C1)\.\d+$/);
        expect(c.statement.length).toBeGreaterThan(20);
        expect(c.implementation.length).toBeGreaterThan(10);
        expect(c.evidence.length).toBeGreaterThan(5);
      }
    }
    expect(d.counts.total).toBe(controls.length);
    expect(d.counts.Implemented + d.counts["Partially implemented"] + d.counts.Planned).toBe(
      d.counts.total,
    );
  });

  test("database tenant separation is stated as partially implemented, plainly", () => {
    const rls = controls.find((c) => c.title === "Tenant separation enforced by the database")!;
    expect(rls.status).toBe("Partially implemented");
    expect(rls.implementation).toContain("144 of the database's 162 tables");
    expect(rls.implementation).toContain("connects to the database as the table owner");
  });

  test("every control that is not implemented has an exception with remediation", () => {
    const referenced = d.exceptions.flatMap((e) => e.controls.split(",").map((s) => s.trim()));
    for (const c of controls.filter((c) => c.status !== "Implemented"))
      expect(referenced).toContain(c.id);
    for (const e of d.exceptions) {
      expect(e.ref).toMatch(/^E-\d{2}$/);
      expect(e.exception.length).toBeGreaterThan(10);
      expect(e.remediation.length).toBeGreaterThan(10);
      for (const id of e.controls.split(",").map((s) => s.trim()))
        expect(controls.map((c) => c.id)).toContain(id);
    }
  });

  test("it carries no development history", () => {
    expect(DOC).not.toMatch(/#\d+/); // PR or issue numbers
    expect(DOC).not.toMatch(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/); // commit SHAs
    expect(DOC).not.toMatch(/\b\d{4}_[a-z0-9_]+\.sql\b/i); // migration file names
    expect(DOC).not.toMatch(/\b(revision|rev\.?)\s*\d+/i); // deployment revisions
    expect(DOC).not.toMatch(/\b(dev\/combined|main branch|feat\/|fix\/)/i); // branches
    expect(DOC).not.toMatch(/\bPR\b/);
  });

  test("narrative sections render as markdown", () => {
    const scope = d.narrative.find((n) => n.id === "scope-and-boundaries")!;
    const html = renderToStaticMarkup(createElement(AgentMarkdown, { text: scope.body }));
    expect(html).toContain("<li");
    expect(html).toContain("Google Cloud");
  });

  test("unwrapMarkdown joins wrapped lines but keeps list items apart", () => {
    expect(unwrapMarkdown("a\nb\n\n- one\n  two\n- three")).toBe("a b\n\n- one two\n- three");
    expect(anchorId("Scope and boundaries")).toBe("scope-and-boundaries");
  });

  test("the PDF export builds from the same document", () => {
    const pdf = buildSoc2Pdf(d);
    expect(pdf.getNumberOfPages()).toBeGreaterThan(d.criteria.length);
    expect(String(pdf.output()).startsWith("%PDF")).toBe(true);
  });
});

describe("SOC 2 controls access", () => {
  test("the menu item sits in the Platform group and shows to super users only", () => {
    const group = NAV_GROUPS.find((g) => g.heading === "Platform")!;
    const item = group.items.find((i) => i.to === "/platform-soc2")!;
    expect(item).toBeDefined();
    expect(item.label).toBe("SOC 2 controls");
    const ctx = (isSuperUser: boolean) =>
      ({ isSuperUser, claimable: !isSuperUser, isOwner: true, governance: true }) as never;
    expect(item.show(ctx(true))).toBe(true);
    expect(item.show(ctx(false))).toBe(false);
    expect(NAV_EXEMPT_PREFIXES).toContain("/platform-soc2");
  });

  test("the server function is behind requirePlatformAdmin", () => {
    const src = read("src/lib/platform-soc2.functions.ts");
    expect(src).toContain(".middleware([requirePlatformAdmin])");
    expect(src).toContain('import("../server/soc2-controls.server")');
  });

  test("the controls document is read only on the server; the engineering note is not shown", () => {
    const server = read("src/server/soc2-controls.server.ts");
    expect(server).toContain('from "../../docs/security/soc2-controls.md?raw"');
    expect(server).not.toContain("soc2-status.md");
    for (const f of [
      "src/routes/platform-soc2.tsx",
      "src/lib/platform-soc2.functions.ts",
      "src/lib/soc2-controls.ts",
      "src/lib/soc2-export.ts",
    ]) {
      expect(read(f)).not.toContain(".md?raw");
      expect(read(f)).not.toContain('soc2-status.md"');
    }
  });

  test("the super admin chapter of the manual names the page", () => {
    const chapter = MANUAL_SECTIONS.find((s) => s.id === "platform")!;
    expect(chapter.steps.some((s) => s.includes("/platform-soc2"))).toBe(true);
  });
});
