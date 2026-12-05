/**
 * Before/after page comparison (docs/perf-evidence.md). Signs in as the local
 * evidence user, opens eight pages and View CV for `rounds` rounds, optionally
 * on a throttled network ("4g": 9 Mbit/s, 60 ms RTT), and writes
 * /tmp/ev-<label>-<throttle>.json.
 *
 *   EV_CID_FILE=… EV_PW_FILE=… FN_NAMES=.output/server/server-fn-names.json \
 *     node scripts/perf-compare.mjs http://localhost:9202 after 3 4g
 */
import { chromium } from "playwright";
import fs from "node:fs";
const [base, label, rounds = "3", throttle = "none"] = process.argv.slice(2);
const cid = fs.readFileSync(process.env.EV_CID_FILE ?? "/tmp/ev-cid", "utf8").trim();
const pw = fs.readFileSync(process.env.EV_PW_FILE ?? "/tmp/ev-pw", "utf8").trim();
const PAGES = [
  "/",
  "/candidates",
  `/candidates/${cid}`,
  "/requisitions",
  "/desk",
  "/interviews",
  "/offers",
  "/reports",
];
const name = (u) => {
  try {
    const j = JSON.parse(Buffer.from(new URL(u).pathname.split("/")[2], "base64url"));
    return (
      j.file
        .split("?")[0]
        .split("/")
        .pop()
        .replace(/\.functions\.ts$|\.ts$/, "") +
      "." +
      j.export.replace("_createServerFn_handler", "")
    );
  } catch {
    const h = new URL(u).pathname.split("/")[2];
    return NAMES[h] ?? h.slice(0, 12);
  }
};
// Production server-fn ids are hashes: pass the build's .output/server/server-fn-names.json as FN_NAMES.
const NAMES = process.env.FN_NAMES ? JSON.parse(fs.readFileSync(process.env.FN_NAMES, "utf8")) : {};
const b = await chromium.launch({ channel: "chrome" });
const out = [];
for (let round = 1; round <= Number(rounds); round++) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const r = await ctx.request.post(base + "/api/auth/login", {
    data: { email: "perf-evidence@example.test", password: pw },
  });
  if (!r.ok()) throw new Error("login " + r.status());
  const p = await ctx.newPage();
  if (throttle === "4g") {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 60,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (3 * 1024 * 1024) / 8,
    });
  }
  let calls = [];
  let navStart = 0;
  const st = new Map();
  p.on("request", (q) => {
    if (q.url().includes("/_serverFn/")) st.set(q, Date.now());
  });
  p.on("requestfinished", async (q) => {
    if (!q.url().includes("/_serverFn/")) return;
    const res = await q.response();
    const body = await res.body().catch(() => Buffer.alloc(0));
    calls.push({
      fn: name(q.url()),
      ms: Date.now() - st.get(q),
      end: Date.now() - navStart,
      bytes: body.length,
      enc: res.headers()["content-encoding"] ?? "none",
    });
  });
  for (const path of PAGES) {
    calls = [];
    const t = Date.now();
    navStart = t;
    await p.goto(base + path, { waitUntil: "networkidle", timeout: 90_000 });
    out.push({
      label,
      round,
      page: path.startsWith("/candidates/") ? "/candidates/:id" : path,
      loadMs: Date.now() - t,
      dataReadyMs: Math.max(0, ...calls.map((c) => c.end)),
      calls: calls.length,
      kb: Math.round(calls.reduce((n, c) => n + c.bytes, 0) / 1024),
      maxCallMs: Math.max(0, ...calls.map((c) => c.ms)),
      enc: [...new Set(calls.map((c) => c.enc))].join(","),
      detail: calls.sort((a, z) => z.ms - a.ms),
    });
  }
  // View CV on the candidate page
  await p.goto(base + `/candidates/${cid}`, { waitUntil: "networkidle" });
  calls = [];
  const btn = p.getByRole("button", { name: /View CV/i }).first();
  if (await btn.count()) {
    const t = Date.now();
    await btn.click();
    await p.waitForLoadState("networkidle");
    await p.waitForTimeout(300);
    out.push({
      label,
      round,
      page: "View CV",
      loadMs: Date.now() - t,
      calls: calls.length,
      kb: Math.round(calls.reduce((n, c) => n + c.bytes, 0) / 1024),
      maxCallMs: Math.max(0, ...calls.map((c) => c.ms)),
      enc: "",
      detail: calls,
    });
  }
  await ctx.close();
}
await b.close();
fs.writeFileSync(`/tmp/ev-${label}-${throttle}.json`, JSON.stringify(out, null, 1));
console.log("wrote", out.length, "rows");
