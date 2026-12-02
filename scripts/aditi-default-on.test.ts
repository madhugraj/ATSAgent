import { readFileSync } from "node:fs";
try {
  const dotEnv = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  for (const line of dotEnv.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !m[1]!.startsWith("DATABASE_URL") && process.env[m[1]!] === undefined)
      process.env[m[1]!] = m[2]!;
  }
} catch {
  // no .env.local — the caller exported everything.
}

import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

const { db } = await import("../src/server/db");
const { agentPolicies, organizations } = await import("../drizzle/schema");
const { loadPolicy, LOCKED_SWITCH, ON_BY_DEFAULT } = await import("../src/server/agents/policy");

let orgId = "";
beforeAll(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname))
    throw new Error("Refusing non-local database");
  orgId = (
    await db
      .insert(organizations)
      .values({ name: "Aditi default", slug: `aditi-${Date.now()}`, status: "active" })
      .returning({ id: organizations.id })
  )[0]!.id;
});
afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

test("Aditi is the only agent on by default, and her switch is locked", () => {
  expect([...ON_BY_DEFAULT]).toEqual(["copilot"]);
  expect([...LOCKED_SWITCH]).toEqual(["copilot"]);
});

test("with no policy row Aditi is on and other agents stay off", async () => {
  expect((await loadPolicy(orgId, "copilot")).enabled).toBe(true);
  expect((await loadPolicy(orgId, "requisition")).enabled).toBe(false);
});

test("an explicit off row and the org-wide pause still switch Aditi off", async () => {
  await db.insert(agentPolicies).values({ orgId, agentType: "copilot", enabled: false });
  expect((await loadPolicy(orgId, "copilot")).enabled).toBe(false);
  await db.update(agentPolicies).set({ enabled: true }).where(eq(agentPolicies.orgId, orgId));
  await db.insert(agentPolicies).values({ orgId, agentType: "*", enabled: false });
  expect((await loadPolicy(orgId, "copilot")).enabled).toBe(false);
});
