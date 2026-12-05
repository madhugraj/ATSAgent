const dir = process.argv[2];
const { computeCoverage } = await import(`${dir}/src/lib/pool-coverage.ts`);
const SK = [
  "react",
  "node.js",
  "python",
  "java",
  "aws",
  "kubernetes",
  "docker",
  "sql",
  "postgresql",
  "typescript",
  "go",
  "spark",
  "kafka",
  "terraform",
  "ml",
  "nlp",
  "pytorch",
  "tensorflow",
  "azure",
  "gcp",
  "redis",
  "graphql",
  "angular",
  "vue",
  "c++",
  "rust",
  "scala",
  "airflow",
  "dbt",
  "tableau",
];
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pool = Array.from({ length: 1523 }, (_, i) => ({
  id: `c${i}`,
  skills: Array.from(
    { length: 14 },
    () => SK[Math.floor(rnd() * SK.length)] + (rnd() < 0.3 ? " developer" : ""),
  ),
  isInternal: i % 10 === 0,
  seenAt: new Date(),
}));
const demands = Array.from({ length: 60 }, (_, i) => ({
  key: `d${i}`,
  kind: "role",
  label: `Role ${i}`,
  skills: Array.from({ length: 8 }, () => SK[Math.floor(rnd() * SK.length)]),
  demand: 2,
}));
computeCoverage(demands, pool);
const runs = [];
for (let i = 0; i < 5; i++) {
  const t = performance.now();
  const out = computeCoverage(demands, pool);
  runs.push(performance.now() - t);
  if (i === 0) globalThis.h = Bun.hash(JSON.stringify(out));
}
runs.sort((a, b) => a - b);
console.log(dir.split("/").pop(), "median ms", runs[2].toFixed(1), "output hash", globalThis.h);
