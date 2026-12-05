/**
 * Perf baseline (docs/perf-fix-plan.md, Phase 0): signs in, opens the main
 * pages in Chrome and records load time, server-function bytes and the slowest
 * server functions per page, then times View CV on the first candidate.
 *
 *   PERF_BASE_URL=http://localhost:9000 PERF_EMAIL=… PERF_PASSWORD=… \
 *     node scripts/perf-baseline.ts [--json out.json]
 *
 * Runs under Node (Playwright's request API breaks under Bun).
 *
 * The credentials are inputs only; nothing is stored.
 */
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

/** Same decoding as serverFnName in src/server/http-metrics.ts (kept dependency-free for Node). */
function serverFnName(pathname: string): string | undefined {
  try {
    const id = pathname.slice("/_serverFn/".length).split("/")[0] ?? "";
    const j = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    const mod = String(j.file)
      .split("?")[0]!
      .split("/")
      .pop()!
      .replace(/\.functions\.ts$|\.ts$/, "");
    return `${mod}.${String(j.export).replace(/_createServerFn_handler$/, "")}`;
  } catch {
    return undefined;
  }
}

const base = (process.env["PERF_BASE_URL"] ?? "http://localhost:9000").replace(/\/$/, "");
const email = process.env["PERF_EMAIL"] ?? "";
const password = process.env["PERF_PASSWORD"] ?? "";
if (!email || !password) {
  console.error("Set PERF_EMAIL and PERF_PASSWORD.");
  process.exit(1);
}
const PAGES = ["/", "/candidates", "/requisitions", "/desk", "/interviews"];

type Call = { fn: string; ms: number; kb: number };
type PageResult = { path: string; loadMs: number; fnCalls: number; fnKb: number; slowest: Call[] };

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const login = await ctx.request.post(`${base}/api/auth/login`, { data: { email, password } });
if (!login.ok()) {
  console.error(`Sign-in failed: ${login.status()}`);
  process.exit(1);
}
const page = await ctx.newPage();
let calls: Call[] = [];
const started = new Map<string, number>();
page.on("request", (r) => {
  if (r.url().includes("/_serverFn/")) started.set(r.url() + r.postData(), Date.now());
});
page.on("response", async (res) => {
  const url = new URL(res.url());
  if (!url.pathname.startsWith("/_serverFn/")) return;
  const t0 = started.get(res.url() + res.request().postData()) ?? Date.now();
  const body = await res.body().catch(() => Buffer.alloc(0));
  calls.push({
    fn: serverFnName(url.pathname) ?? "unknown",
    ms: Date.now() - t0,
    kb: Math.round(body.length / 102.4) / 10,
  });
});

const results: PageResult[] = [];
for (const path of [...PAGES, "/candidates"]) {
  calls = [];
  const t = Date.now();
  await page.goto(base + path, { waitUntil: "networkidle", timeout: 60_000 });
  const loadMs = Date.now() - t;
  results.push({
    path,
    loadMs,
    fnCalls: calls.length,
    fnKb: Math.round(calls.reduce((n, c) => n + c.kb, 0)),
    slowest: calls.sort((a, b) => b.ms - a.ms).slice(0, 3),
  });
}
// The repeat /candidates visit is the warm number.
results[results.length - 1]!.path = "/candidates (warm)";

const cand = await page
  .locator('a[href^="/candidates/"]')
  .first()
  .getAttribute("href")
  .catch(() => null);
let cvMs: number | null = null;
if (cand) {
  await page.goto(base + cand, { waitUntil: "networkidle" });
  const button = page.getByRole("button", { name: /View CV/i }).first();
  if (await button.count()) {
    const t = Date.now();
    await button.click();
    await page.waitForLoadState("networkidle");
    cvMs = Date.now() - t;
  }
}
await browser.close();

console.table(
  results.map((r) => ({
    page: r.path,
    "load ms": r.loadMs,
    "fn calls": r.fnCalls,
    "fn KB": r.fnKb,
    slowest: r.slowest.map((c) => `${c.fn} ${c.ms}ms`).join(", "),
  })),
);
console.log(`View CV: ${cvMs === null ? "not measured (no candidate or CV)" : `${cvMs} ms`}`);
const out = process.argv.indexOf("--json");
if (out > 0 && process.argv[out + 1])
  writeFileSync(
    process.argv[out + 1]!,
    JSON.stringify({ base, at: new Date().toISOString(), results, cvMs }, null, 2),
  );
