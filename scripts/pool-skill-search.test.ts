/**
 * The copilot's pool counts are deterministic: same skills and filters, same
 * count, same names in the same order, every page once (no top-N cap, no AI).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { candidates, organizations } from "../drizzle/schema";
import { db } from "../src/server/db";
import {
  cleanSkills,
  comparePoolRows,
  needed,
  poolSkillSearch,
} from "../src/server/candidates/pool-skill-search.server";
import { talentAvailability } from "../src/server/agents/tools-ontology";

const stamp = Date.now();
let orgId = "";

beforeAll(async () => {
  const url = process.env["DATABASE_URL"] ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  const [o] = await db
    .insert(organizations)
    .values({ name: "Pool Search Org", slug: `pool-search-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  const seed = (
    name: string,
    years: number,
    skills: string[],
    extra: Partial<typeof candidates.$inferInsert> = {},
  ) => ({
    orgId,
    fullName: name,
    email: `${name.toLowerCase().split(" ").join(".")}-${stamp}@example.test`,
    experienceYears: String(years),
    skills,
    resumeText: `${name}. Skills: ${skills.join(", ")}.`,
    location: "Dublin, Ireland",
    ...extra,
  });
  await db
    .insert(candidates)
    .values([
      seed("All Four Senior", 15, ["Kafka", "Spark", "Airflow", "dbt"]),
      seed("All Four Junior", 3, ["Kafka", "Spark", "Airflow", "dbt"], { location: "Madrid" }),
      seed("Three Of Four", 12, ["Kafka", "Spark", "Airflow"], { isInternal: true }),
      seed("Two Of Four", 9, ["Kafka", "Spark"]),
      seed("One Of Four", 20, ["Kafka"]),
      seed("Role Only", 15, ["Kafka", "Spark", "Airflow", "dbt"], { poolUse: "role_only" }),
      ...Array.from({ length: 30 }, (_, i) => seed(`Spark Person ${i}`, 5 + (i % 3), ["Spark"])),
    ]);
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

const skills = ["Kafka", "Spark", "Airflow", "dbt"];

describe("pool skill search", () => {
  test("pure helpers", () => {
    expect(cleanSkills([" Kafka", "kafka", "", "Spark"])).toEqual(["Kafka", "Spark"]);
    expect([needed("all", 4), needed("most", 4), needed("most", 5), needed("any", 4)]).toEqual([
      4, 2, 3, 1,
    ]);
    const r = (id: string, m: number, y: number | null) =>
      ({ candidateId: id, matched: Array(m).fill("x"), experienceYears: y }) as never;
    expect([r("b", 1, 9), r("a", 2, 1), r("c", 1, 9)].sort(comparePoolRows)).toEqual([
      r("a", 2, 1),
      r("b", 1, 9),
      r("c", 1, 9),
    ]);
  });

  test("the same question gives the same answer, in the same order", async () => {
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => poolSkillSearch(orgId, { skills, match: "most" })),
    );
    for (const r of runs) expect(JSON.stringify(r)).toBe(JSON.stringify(runs[0]));
    expect(runs[0]!.rows.map((r) => r.name)).toEqual([
      "All Four Senior",
      "All Four Junior",
      "Three Of Four",
      "Two Of Four",
    ]);
  });

  test("modes, filters and the role-only CV", async () => {
    const all = await poolSkillSearch(orgId, { skills });
    expect(all.total).toBe(2); // the role-only CV is never counted
    expect((await poolSkillSearch(orgId, { skills, experienceMin: 10 })).total).toBe(1);
    expect((await poolSkillSearch(orgId, { skills, location: "madrid" })).total).toBe(1);
    const most = await poolSkillSearch(orgId, { skills, match: "most" });
    expect([most.total, most.strong, most.partial, most.internal]).toEqual([4, 2, 2, 1]);
    expect((await poolSkillSearch(orgId, { skills, match: "any" })).total).toBe(35);
  });

  test("a compound skill counts by its phrase or any part", async () => {
    const r = await poolSkillSearch(orgId, {
      skills: ["Kafka or RabbitMQ", "Workflow (Airflow, dbt)"],
    });
    expect(r.rows.map((x) => x.name).slice(0, 3)).toEqual([
      "All Four Senior",
      "Three Of Four",
      "All Four Junior",
    ]);
    expect(r.total).toBe(3);
  });

  test("every match is counted and paged once", async () => {
    const ids: string[] = [];
    let first = await poolSkillSearch(orgId, { skills: ["Spark"] });
    expect(first.total).toBe(34);
    for (let page = first; ;) {
      ids.push(...page.rows.map((r) => r.candidateId));
      if (page.nextOffset == null) break;
      page = await poolSkillSearch(orgId, { skills: ["Spark"], offset: page.nextOffset });
      first = page;
    }
    expect(ids.length).toBe(34);
    expect(new Set(ids).size).toBe(34);
  });

  test("talent availability: the title is a label, the numbers never move", async () => {
    const a = await talentAvailability(orgId, { title: "Data engineer", skills });
    const b = await talentAvailability(orgId, { title: "Streaming platform lead", skills });
    expect(b).toEqual(a);
    expect([a.strong, a.partial, a.internal]).toEqual([2, 2, 1]);
    expect(a.best.map((x) => x.coverage)).toEqual(["100%", "100%", "75%", "50%"]);
    // Aditi links each named candidate to the page the tool returned.
    for (const x of a.best) expect(x.page).toBe(`/candidates/${x.candidateId}`);
  });
});
