/**
 * Search reads typed text one way everywhere (src/lib/search-text.ts):
 * `"java"`, “java”, `JAVA` and `  java ` find what `java` finds, in the talent
 * pool box, Aditi's keyword counts and every list filter; c++ / c# / .net are
 * whole words; % and _ are never wildcards; e-mail and inbox lookups are exact.
 *
 * Run: DATABASE_URL=<disposable local db> bun test scripts/search-robust.test.ts
 */
import { readFileSync } from "node:fs";
try {
  const dotEnv = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of dotEnv.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !m[1]!.startsWith("DATABASE_URL") && process.env[m[1]!] === undefined)
      process.env[m[1]!] = m[2]!;
  }
} catch {
  // no .env.local — the caller must have exported everything.
}
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { escapeLike, matchesSearch, normaliseSearch, plainSearch } from "../src/lib/search-text";
import { poolQueryText } from "../src/lib/search-query";
import { filterPoolRows, poolFiltersSchema, wordsOf } from "../src/lib/pool-table";
import { listRequisitionPage } from "../src/lib/requisition-list";
import { mentionsSkill } from "../src/lib/shortlist";

const { db } = await import("../src/server/db");
const S = await import("../drizzle/schema");
const { expandKeyword, keywordSql, typedAbbreviation } =
  await import("../src/server/thesaurus/thesaurus.server");
const { sameEmail } = await import("../src/server/same-email");
const { candidateProfiles } = await import("../src/server/candidates/candidate-profiles.server");

describe("one reading of typed text", () => {
  test("quotes, curly quotes and spacing", () => {
    expect(normaliseSearch("  “java”   spring\tboot ")).toBe('"java" spring boot');
    for (const q of ['"java"', "“java”", "java ", "  java", '"java', "'java'"])
      expect(plainSearch(q)).toBe("java");
    expect(plainSearch('""')).toBe("");
  });
  test("every word in some field, never across two fields joined", () => {
    expect(matchesSearch('"java"', ["Java Developer"])).toBe(true);
    expect(matchesSearch("  spring   boot ", ["Spring Boot engineer"])).toBe(true);
    expect(matchesSearch("pune java", ["Pune", "Java"])).toBe(true);
    expect(matchesSearch("ne ja", ["Pune", "Java"])).toBe(true);
    expect(matchesSearch("neja", ["Pune", "Java"])).toBe(false);
    expect(matchesSearch("", ["anything"])).toBe(true);
    expect(matchesSearch("qa-auto-", ["qa-auto-Java Backend Engineer"])).toBe(true);
  });
  test("LIKE wildcards are escaped, not deleted", () => {
    expect(escapeLike("qa_auto 100%")).toBe("qa\\_auto 100\\%");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
  });
});

describe("talent pool box", () => {
  test("a plain search loses its quotes; a boolean one keeps its phrases", () => {
    expect(poolQueryText('"java"')).toBe("java");
    expect(poolQueryText("“java”")).toBe("java");
    expect(poolQueryText('""')).toBe("");
    expect(poolQueryText('"team lead" AND java')).toBe('"team lead" AND java');
    expect(poolQueryText("“team lead” OR java")).toBe('"team lead" OR java');
  });
  test("c++, c#, .net and node.js are whole words; a full stop is not", () => {
    expect(wordsOf("C++, C# and .NET; Node.js. Pune.")).toEqual([
      "c++",
      "c#",
      "and",
      ".net",
      "node.js",
      "pune",
    ]);
    expect(wordsOf("D.C. Net Ltd")).toEqual(["d.c", "net", "ltd"]);
  });
  test("a profile skill counts before the CV is in the search index", () => {
    const row = (id: string, skills: string[]) =>
      ({
        candidate: { id, full_name: `P ${id}`, skills, source: "manual" },
        apps: [],
        primary: null,
        stage: null,
      }) as never;
    const rows = [row("a", ["Java", "Spring"]), row("b", ["JavaScript"]), row("c", ["C++"])];
    const f = (q: string) => poolFiltersSchema.parse({ q });
    const found = (q: string, ids: string[]) =>
      filterPoolRows(rows, f(q), { userId: "u", textIds: new Set(ids), textMode: "semantic" }).map(
        (r: { candidate: { id: string } }) => r.candidate.id,
      );
    // The index knew only "c"; "a" is found by its profile skill, "b" is not java.
    expect(found("java", ["c"])).toEqual(["a", "c"]);
    expect(found("c++", ["x"])).toEqual(["c"]);
  });
  test("the start of a name finds the person when the search ran by meaning", () => {
    const rows = [
      { candidate: { id: "s", full_name: "Srinivas Rao", skills: [], source: "manual" } },
      { candidate: { id: "l", full_name: "Lata Menon", skills: [], source: "manual" } },
    ].map((r) => ({ ...r, apps: [], primary: null, stage: null })) as never[];
    // A CV mentioning "Sri Lanka" made the meaning search non-empty.
    const got = filterPoolRows(rows, poolFiltersSchema.parse({ q: "Sri" }), {
      userId: "u",
      textIds: new Set(["other"]),
      textMode: "semantic",
    }).map((r: { candidate: { id: string } }) => r.candidate.id);
    expect(got).toEqual(["s"]);
  });
});

describe("list filters", () => {
  test("the requisitions list reads quotes, case and spacing", () => {
    const rows = [
      {
        id: "1",
        code: "REQ-2026-013",
        title: "qa-auto-fn-Java Backend Engineer",
        status: "approved",
        department_id: null,
        created_at: "2026-12-01",
      },
      {
        id: "2",
        code: "REQ-2026-014",
        title: "Sales Lead",
        status: "approved",
        department_id: null,
        created_at: "2026-12-02",
      },
    ];
    const page = (query: string) =>
      listRequisitionPage(rows as never, {
        query,
        status: "all",
        department: "all",
        sort: "newest",
        page: 1,
      }).rows.map((r: { id: string }) => r.id);
    for (const q of ['"qa-auto-"', "“java”", "JAVA", "  java   backend ", "req-2026-013"])
      expect(page(q)).toEqual(["1"]);
  });
  test("the pool pre-rank reads skills as whole words", () => {
    const w = (s: string) =>
      s
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/)
        .filter(Boolean);
    expect(mentionsSkill(w("JavaScript, React"), "Java")).toBe(false);
    expect(mentionsSkill(w("Java 17, Spring"), "java")).toBe(true);
    expect(mentionsSkill(w("SpringBoot microservices"), "Spring Boot")).toBe(true);
    expect(mentionsSkill(w("C++ and C#"), "C#")).toBe(true);
    expect(mentionsSkill(w("C programming"), "C++")).toBe(false);
    // Dotted names match whole or by their parts.
    expect(mentionsSkill(w("Built APIs in Node.js and React.js"), "Node")).toBe(true);
    expect(mentionsSkill(w("Built APIs in Node.js"), "Node.js")).toBe(true);
    expect(mentionsSkill(w("ASP.NET Core services"), ".NET")).toBe(true);
    expect(mentionsSkill(w("Wrote Java.Worked at Acme"), "Java")).toBe(true);
    expect(mentionsSkill(w("Node.js"), "JavaScript")).toBe(false);
  });
  test("no list filter builds one string from several fields", () => {
    for (const f of [
      "src/routes/matching.tsx",
      "src/routes/requisitions.$id.tsx",
      "src/routes/interviews.index.tsx",
      "src/routes/index.tsx",
      "src/routes/team.tsx",
      "src/lib/requisition-list.ts",
    ])
      expect(readFileSync(f, "utf8")).toContain("matchesSearch(");
  });
});

describe("Aditi keyword counts", () => {
  test("a long word typed in capitals is the ordinary name; initialisms stay exact", () => {
    expect(typedAbbreviation("JAVA")).toBe(false);
    expect(typedAbbreviation("KAFKA")).toBe(false);
    expect(typedAbbreviation("SAP")).toBe(true);
    expect(typedAbbreviation("IT")).toBe(true);
    expect(typedAbbreviation("REST")).toBe(true);
    expect(typedAbbreviation("Java")).toBe(false);
  });
});

let orgId = "";
let otherOrgId = "";
const stamp = Date.now();

beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [org] = await db
    .insert(S.organizations)
    .values({ name: "Search A", slug: `search-a-${stamp}`, status: "active" })
    .returning();
  const [other] = await db
    .insert(S.organizations)
    .values({
      name: "Search B",
      slug: `search-b-${stamp}`,
      status: "active",
      inboxSlug: `searchb${stamp}`,
    } as never)
    .returning();
  orgId = org!.id;
  otherOrgId = other!.id;
  const cv = (name: string, resumeText: string, skills: string[]) => ({
    orgId,
    fullName: name,
    email: `${name.replace(/\s/g, "").toLowerCase()}-${stamp}@x.test`,
    resumeText,
    skills,
  });
  await db
    .insert(S.candidates)
    .values([
      cv("Ravi Kumar", "Built trading systems in C++ and Java 17.", ["C++", "Java"]),
      cv("Ravi Shankar", "Sales lead.", ["Sales"]),
      cv("Anita Rao", "Front end in JavaScript; .NET services.", ["JavaScript", ".NET"]),
      cv("Sean O’Brien", "Read O’Reilly books on Go.", ["Go"]),
      cv("Kavya Pool", "Kotlin services on Android.", ["Kotlin"]),
      { ...cv("Rohan Portal", "Kotlin backend at a bank.", ["Kotlin"]), poolUse: "role_only" },
      cv("Nora Shift", "NOC shift lead: alarms and tickets.", ["Monitoring"]),
      cv("Omar Centre", "Analyst in the Network Operations Centre.", ["Telecom"]),
    ] as never);
});

beforeAll(async () => {
  // The glossary knows NOC only as a case-sensitive abbreviation.
  const [c] = await db
    .insert(S.thesaurusConcepts)
    .values({ label: "Network Operations Centre", orgId } as never)
    .returning();
  await db.insert(S.thesaurusLabels).values(
    [
      { text: "NOC", textNorm: "noc", caseSensitive: true },
      {
        text: "Network Operations Centre",
        textNorm: "network operations centre",
        caseSensitive: false,
      },
    ].map((l) => ({ ...l, conceptId: c!.id, orgId, trust: "approved", source: "person" })) as never,
  );
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId].filter(Boolean))
    await db.delete(S.organizations).where(eq(S.organizations.id, id));
});

async function countFor(keyword: string) {
  const k = await expandKeyword(orgId, keyword);
  const rows = await db
    .select({ name: S.candidates.fullName })
    .from(S.candidates)
    .where(and(eq(S.candidates.orgId, orgId), keywordSql(k)));
  return rows.map((r) => r.name).sort();
}

describe("Aditi keyword counts on real rows", () => {
  test('`"java"`, “java”, JAVA and `java ` count like java (and never JavaScript)', async () => {
    const java = await countFor("java");
    expect(java).toEqual(["Ravi Kumar"]);
    for (const q of ['"java"', "“java”", "JAVA", "java "]) expect(await countFor(q)).toEqual(java);
  });
  test("c++ and .net are found as whole words", async () => {
    expect(await countFor("c++")).toEqual(["Ravi Kumar"]);
    expect(await countFor(".net")).toEqual(["Anita Rao"]);
  });
  test("a short word typed in lower case finds its abbreviation", async () => {
    const both = ["Nora Shift", "Omar Centre"];
    expect(await countFor("NOC")).toEqual(both);
    for (const q of ["noc", "Noc", '"noc"']) expect(await countFor(q)).toEqual(both);
  });
  test("a keyword of quote marks alone matches no one", async () => {
    for (const q of ['"', '""', "''", "“”"]) expect(await countFor(q)).toEqual([]);
  });
  test("a straight apostrophe finds a curly one in names and CVs", async () => {
    expect(await countFor("O'Reilly")).toEqual(["Sean O’Brien"]);
    const p = await candidateProfiles(orgId, ["Sean O'Brien", "o'brien"]);
    expect(p.profiles).toHaveLength(2);
    expect(p.notFound).toEqual([]);
  });
  test("part of a name finds the one candidate, and guesses nothing when several match", async () => {
    const one = await candidateProfiles(orgId, ["kumar"]);
    expect(
      one.profiles.map((p: { name?: string; fullName?: string }) => p.name ?? p.fullName),
    ).toEqual(["Ravi Kumar"]);
    expect(one.notFound).toEqual([]);
    const exact = await candidateProfiles(orgId, ["Anita Rao", "Nobody Here"]);
    expect(exact.notFound).toEqual(["Nobody Here"]);
    const many = await candidateProfiles(orgId, ["Ravi"]);
    expect(many.profiles).toHaveLength(0);
    expect(many.notFound).toEqual(["Ravi"]);
    const quoted = await candidateProfiles(orgId, ["“Anita Rao”"]);
    expect(quoted.profiles).toHaveLength(1);
  });
});

describe("Aditi and the talent pool page agree on role-only CVs", () => {
  test("Aditi counts pool CVs and says how many role-only CVs it left out", async () => {
    const { cvKeywordSearch } = await import("../src/server/candidates/cv-language.server");
    const r = await cvKeywordSearch(orgId, { keywords: ["kotlin"] });
    expect(r.cvs).toBe(1);
    expect(r.candidates.map((c: { name: string }) => c.name)).toEqual(["Kavya Pool"]);
    expect(r.roleOnlyCvs).toBe(1);
  });
  test("the pool page lists both and has a Role-only view", () => {
    const row = (id: string, pool_use: string) =>
      ({
        candidate: { id, full_name: `P ${id}`, skills: [], source: "manual", pool_use },
        apps: [],
        primary: null,
        stage: null,
      }) as never;
    const rows = [row("a", "pool"), row("b", "role_only")];
    const ids = (view: string) =>
      filterPoolRows(rows, poolFiltersSchema.parse({ view }), { userId: "u" }).map(
        (r: { candidate: { id: string } }) => r.candidate.id,
      );
    expect(ids("all")).toEqual(["a", "b"]);
    expect(ids("role_only")).toEqual(["b"]);
  });
});

describe("pool box finds the word in a CV the index has not read", () => {
  test('java, "java" and JAVA find the same people as Aditi, never JavaScript', async () => {
    const { poolSearch } = await import("../src/server/thesaurus/pool-search.server");
    const names = async (q: string) => {
      const r = await poolSearch(orgId, q);
      const ids = [...(r?.ids ?? [])];
      if (!ids.length) return [];
      const rows = await db
        .select({ id: S.candidates.id, name: S.candidates.fullName })
        .from(S.candidates)
        .where(eq(S.candidates.orgId, orgId));
      return rows
        .filter((x) => ids.includes(x.id))
        .map((x) => x.name)
        .sort();
    };
    expect(await names("java")).toEqual(await countFor("java"));
    for (const q of ['"java"', "\u201CJAVA\u201D", " java "])
      expect(await names(q)).toEqual(["Ravi Kumar"]);
    expect(await names("c++ AND java")).toEqual(["Ravi Kumar"]);
    expect(await names(".net")).toEqual(["Anita Rao"]);
  });
});

describe("exact lookups are never patterns", () => {
  test("a partner name of quote marks alone never lists other organisations", () => {
    const src = readFileSync(
      new URL("../src/lib/collaboration.functions.ts", import.meta.url),
      "utf8",
    );
    expect(src).toMatch(
      /const partner = plainSearch\(data\.partnerName\);\s*if \(partner\.length < 2\)/,
    );
  });
  test("an underscore in an address does not match another address", async () => {
    await db
      .insert(S.orgMembers)
      .values({ orgId, email: `john.doe-${stamp}@x.test`, status: "active" } as never);
    const hit = (email: string) =>
      db
        .select({ id: S.orgMembers.id })
        .from(S.orgMembers)
        .where(and(eq(S.orgMembers.orgId, orgId), sameEmail(S.orgMembers.email, email)));
    expect(await hit(`john_doe-${stamp}@x.test`)).toHaveLength(0);
    expect(await hit(`JOHN.DOE-${stamp}@X.TEST`)).toHaveLength(1);
  });
  test("a % inbox address finds no organisation", async () => {
    const find = (slug: string) =>
      db
        .select({ id: S.organizations.id })
        .from(S.organizations)
        .where(sameEmail(S.organizations.inboxSlug, slug));
    expect(await find("%")).toHaveLength(0);
    expect(await find(`searchb${stamp}`)).toHaveLength(1);
    for (const f of [
      "src/lib/local-inbox.server.ts",
      "src/lib/org.functions.ts",
      "src/lib/platform.functions.ts",
    ])
      expect(readFileSync(f, "utf8")).not.toMatch(/ilike\([^)]*,\s*(email|slug)\)/);
  });
});
