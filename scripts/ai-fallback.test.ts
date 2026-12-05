/**
 * Secondary AI provider (migration 0101): a request the primary provider refuses
 * or fails is retried once on the organisation's fallback provider with its own
 * key, and the ledger marks that row served_by_fallback. Provider HTTP is stubbed;
 * settings, keys and the ledger use the test database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { aiSettings, aiUsageEvents, organizations } from "../drizzle/schema";
import {
  aiAgentStep,
  resetFailoverBreaker,
  shouldFailOver,
  writeProviderKey,
} from "../src/lib/ai-gateway.server";
import { SPEND_CAP_MESSAGE } from "../src/server/ai-spend-cap";
import { db } from "../src/server/db";

const stamp = Date.now();
let orgId = "";
const realFetch = globalThis.fetch;

/** Google answers with `googleStatus`; Anthropic answers "from the fallback". */
function stubProviders(googleStatus: number): string[] {
  const hosts: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    hosts.push(new URL(u).host);
    if (u.includes("generativelanguage.googleapis.com")) {
      return googleStatus === 200
        ? new Response(
            JSON.stringify({
              candidates: [
                { content: { parts: [{ text: "from the primary" }] }, finishReason: "STOP" },
              ],
              usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
            }),
            { status: 200 },
          )
        : new Response(JSON.stringify({ error: { message: "Spending cap exceeded" } }), {
            status: googleStatus,
          });
    }
    return new Response(
      JSON.stringify({
        content: [{ type: "text", text: "from the fallback" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 5, output_tokens: 3 },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  return hosts;
}

const step = () =>
  aiAgentStep({
    orgId,
    feature: "copilot",
    system: "You are a test agent.",
    messages: [{ role: "user", content: "hello" }],
  });

const ledger = () =>
  db
    .select({
      provider: aiUsageEvents.provider,
      status: aiUsageEvents.status,
      servedByFallback: aiUsageEvents.servedByFallback,
    })
    .from(aiUsageEvents)
    .where(eq(aiUsageEvents.orgId, orgId))
    .orderBy(aiUsageEvents.createdAt);

beforeAll(async () => {
  const [o] = await db
    .insert(organizations)
    .values({ name: "Fallback Org", slug: `fallback-${stamp}`, status: "active" })
    .returning({ id: organizations.id });
  orgId = o!.id;
  await db.insert(aiSettings).values({
    orgId,
    singleton: true,
    provider: "google",
    model: "gemini-primary",
    fallbackProvider: "anthropic",
    fallbackModel: "claude-secondary",
  });
  await writeProviderKey(orgId, "google", "google-key");
  await writeProviderKey(orgId, "anthropic", "anthropic-key");
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  resetFailoverBreaker();
  await db.delete(aiUsageEvents).where(eq(aiUsageEvents.orgId, orgId));
});

afterAll(async () => {
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("AI fallback provider", () => {
  test("a refused primary request is served by the fallback and marked in the ledger", async () => {
    const hosts = stubProviders(429);
    const res = await step();
    expect(res.ok).toBe(true);
    expect(res.ok && res.text).toBe("from the fallback");
    expect(hosts).toEqual(["generativelanguage.googleapis.com", "api.anthropic.com"]);
    expect(await ledger()).toEqual([
      { provider: "google", status: "error", servedByFallback: false },
      { provider: "anthropic", status: "ok", servedByFallback: true },
    ]);
  });

  test("a healthy primary never touches the fallback", async () => {
    const hosts = stubProviders(200);
    const res = await step();
    expect(res.ok && res.text).toBe("from the primary");
    expect(hosts).toEqual(["generativelanguage.googleapis.com"]);
  });

  test("a forced config (model test) never fails over", async () => {
    const hosts = stubProviders(503);
    const res = await aiAgentStep({
      orgId,
      feature: "model_test",
      config: { provider: "google", model: "gemini-primary", apiKey: "k" },
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });
    expect(res.ok).toBe(false);
    expect(hosts).toEqual(["generativelanguage.googleapis.com"]);
  });

  test("with fallback turned off the primary's error stands", async () => {
    await db
      .update(aiSettings)
      .set({ fallbackProvider: null, fallbackModel: null })
      .where(and(eq(aiSettings.orgId, orgId)));
    try {
      const hosts = stubProviders(500);
      const res = await step();
      expect(res.ok).toBe(false);
      expect(hosts).toEqual(["generativelanguage.googleapis.com"]);
    } finally {
      await db
        .update(aiSettings)
        .set({ fallbackProvider: "anthropic", fallbackModel: "claude-secondary" })
        .where(eq(aiSettings.orgId, orgId));
    }
  });

  test("after three failovers in a row the primary is skipped until it may have recovered", async () => {
    const hosts = stubProviders(503);
    for (let i = 0; i < 3; i++) expect((await step()).ok).toBe(true);
    expect(hosts.filter((h) => h.startsWith("generativelanguage"))).toHaveLength(3);
    hosts.length = 0;
    const res = await step();
    expect(res.ok && res.text).toBe("from the fallback");
    // Straight to the secondary: no wasted wait on the primary.
    expect(hosts).toEqual(["api.anthropic.com"]);
  });

  test("a primary success resets the count", async () => {
    stubProviders(503);
    await step();
    await step();
    stubProviders(200);
    expect((await step()).ok).toBe(true);
    const hosts = stubProviders(503);
    await step();
    expect(hosts).toEqual(["generativelanguage.googleapis.com", "api.anthropic.com"]);
  });

  test("the organisation's own token cap and schema failures do not fail over", () => {
    expect(shouldFailOver({ ok: false, status: 429, message: SPEND_CAP_MESSAGE })).toBe(false);
    expect(
      shouldFailOver({ ok: false, status: 502, message: "AI response failed schema validation." }),
    ).toBe(false);
    expect(shouldFailOver({ ok: false, status: 429, message: "Spending cap exceeded" })).toBe(true);
    expect(shouldFailOver({ ok: false, status: 401, message: "invalid key" })).toBe(true);
  });
});
