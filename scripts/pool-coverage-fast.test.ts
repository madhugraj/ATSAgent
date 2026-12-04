import { describe, expect, test } from "bun:test";
import {
  COVERAGE,
  computeCoverage,
  skillMatches,
  statusOf,
  type PoolPerson,
} from "../src/lib/pool-coverage";

/** The original per-pair algorithm, kept as the reference the fast path must equal. */
function naive(skills: string[], pool: PoolPerson[]) {
  let strong = 0;
  let partial = 0;
  for (const p of pool) {
    const hits = skills.filter((w) => p.skills.some((h) => skillMatches(h, w))).length;
    const cov = hits / skills.length;
    if (cov >= COVERAGE.strong) strong++;
    else if (cov >= COVERAGE.partial) partial++;
  }
  return { strong, partial };
}

describe("computeCoverage (normalise-once fast path)", () => {
  test("matches the per-pair reference on a mixed pool", () => {
    let seed = 3;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const vocab = [
      "Java",
      "JavaScript",
      "C",
      "C++",
      "C#",
      "Go",
      "Golang",
      "R",
      "React.js",
      "React",
      "Node.js",
      "Selenium WebDriver",
      "Test Automation",
      "AWS",
      "  aws  ",
      "SQL",
      "PL/SQL",
      "Kubernetes",
      "K8s",
      "Data Analysis",
    ];
    const pick = (n: number) =>
      Array.from({ length: n }, () => vocab[Math.floor(rnd() * vocab.length)]!);
    const pool: PoolPerson[] = Array.from({ length: 300 }, (_, i) => ({
      id: `${i}`,
      skills: pick(1 + Math.floor(rnd() * 8)),
      isInternal: i % 5 === 0,
      seenAt: new Date(),
    }));
    const demands = Array.from({ length: 25 }, (_, i) => ({
      key: `d${i}`,
      kind: "role" as const,
      label: `d${i}`,
      skills: pick(2 + (i % 6)),
      demand: 1 + (i % 3),
    }));
    const rows = computeCoverage(demands, pool);
    for (const r of rows) {
      const d = demands.find((x) => x.key === r.key)!;
      const skills = [...new Set(d.skills.map((s) => s.trim()).filter(Boolean))].slice(0, 15);
      const ref = naive(skills, pool);
      expect({ strong: r.strong, partial: r.partial }).toEqual(ref);
      expect(r.status).toBe(statusOf(Math.round((ref.strong / Math.max(d.demand, 1)) * 10) / 10));
    }
  });
});
