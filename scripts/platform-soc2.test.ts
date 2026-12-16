/**
 * Platform → SOC 2 status (/platform-soc2): the page shows
 * docs/security/soc2-status.md, split into its sections, to platform super
 * admins only, and the document never ships in the browser bundle.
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
import { parseSoc2Status, sectionId, unwrapMarkdown } from "../src/lib/soc2-status";
import { MANUAL_SECTIONS } from "../src/lib/user-manual";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DOC = read("docs/security/soc2-status.md");

describe("SOC 2 status parsing", () => {
  test("the real document splits into its numbered sections", () => {
    const s = parseSoc2Status(DOC);
    expect(s.title).toContain("SOC 2 status");
    expect(s.lastChecked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(s.sections.length).toBeGreaterThanOrEqual(8);
    expect(s.sections[0]!.heading).toBe("1. Data at rest");
    expect(s.sections[0]!.id).toBe("data-at-rest");
    expect(s.sections.map((x) => x.heading)).toContain("8. One-shot deployment plan");
    expect(new Set(s.sections.map((x) => x.id)).size).toBe(s.sections.length);
    // Nothing before the first section leaks into it, and nothing is dropped.
    expect(s.intro).toContain("SOC 2 is an audit");
    expect(s.sections[0]!.body).not.toContain("SOC 2 is an audit");
    for (const sec of s.sections) expect(sec.body.trim()).not.toBe("");
  });

  test("a section renders its table as a table", () => {
    const s = parseSoc2Status(DOC);
    const html = renderToStaticMarkup(createElement(AgentMarkdown, { text: s.sections[0]!.body }));
    expect(html).toContain("<table");
    expect(html).not.toContain("| ---");
  });

  test("soft-wrapped lines join; tables, lists and blank lines stay", () => {
    const md =
      "One line\nwrapped here.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- item\n  goes on\n- next";
    expect(unwrapMarkdown(md)).toBe(
      "One line wrapped here.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- item goes on\n- next",
    );
  });

  test("ids come from the heading, numbers dropped, repeats made unique", () => {
    expect(sectionId("2. Tenant isolation (who can see which organisation's data)")).toBe(
      "tenant-isolation-who-can-see-which-organisation-s-data",
    );
    const s = parseSoc2Status("# T\n\n## 1. Notes\na\n## 2. Notes\nb");
    expect(s.sections.map((x) => x.id)).toEqual(["notes", "notes-2"]);
    expect(s.lastChecked).toBeNull();
  });
});

describe("SOC 2 status access", () => {
  test("the menu item sits in the Platform group and shows to super users only", () => {
    const group = NAV_GROUPS.find((g) => g.heading === "Platform")!;
    const item = group.items.find((i) => i.to === "/platform-soc2")!;
    expect(item).toBeDefined();
    const ctx = (isSuperUser: boolean) =>
      ({ isSuperUser, claimable: !isSuperUser, isOwner: true, governance: true }) as never;
    expect(item.show(ctx(true))).toBe(true);
    expect(item.show(ctx(false))).toBe(false);
    expect(NAV_EXEMPT_PREFIXES).toContain("/platform-soc2");
  });

  test("the server function is behind requirePlatformAdmin", () => {
    const src = read("src/lib/platform-soc2.functions.ts");
    expect(src).toContain(".middleware([requirePlatformAdmin])");
    expect(src).toContain('import("../server/soc2-status.server")');
  });

  test("the document is read only on the server, never in the page bundle", () => {
    expect(read("src/server/soc2-status.server.ts")).toContain(
      'from "../../docs/security/soc2-status.md?raw"',
    );
    for (const f of [
      "src/routes/platform-soc2.tsx",
      "src/lib/platform-soc2.functions.ts",
      "src/lib/soc2-status.ts",
    ])
      expect(read(f)).not.toContain("soc2-status.md?raw");
  });

  test("the super admin chapter of the manual names the page", () => {
    const chapter = MANUAL_SECTIONS.find((s) => s.id === "platform")!;
    expect(chapter.steps.some((s) => s.includes("/platform-soc2"))).toBe(true);
  });
});
