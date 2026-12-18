/**
 * Secondary AI provider (migration 0101): a request the primary provider refuses
 * or fails is retried once on the organisation's fallback provider with its own
 * key, and the ledger marks that row served_by_fallback. Provider HTTP is stubbed;
 * settings, keys and the ledger use the test database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { aiProviderCredentials, aiSettings, aiUsageEvents, organizations } from "../drizzle/schema";
import {
  aiEmbed,
  aiAgentStep,
  aiJson,
  resetFailoverBreaker,
  shouldFailOver,
  writeProviderKey,
  writeVoiceServiceAccount,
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
  await db.update(organizations).set({ aiThirdFallback: true }).where(eq(organizations.id, orgId));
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

  test("a rejected thought signature is retried once on the primary with the stand-in", async () => {
    const bodies: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      bodies.push(String(init?.body ?? ""));
      if (u.includes("generativelanguage.googleapis.com") && bodies.length === 1)
        return new Response(JSON.stringify({ error: { message: "Invalid thought signature." } }), {
          status: 400,
        });
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "resumed" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const res = await aiAgentStep({
      orgId,
      feature: "copilot",
      system: "You are a test agent.",
      messages: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "1", name: "a", args: {}, signature: "old" }],
        },
        { role: "tool", toolCallId: "1", name: "a", content: "{}" },
      ],
    });
    expect(res.ok && res.text).toBe("resumed");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain('"thoughtSignature":"old"');
    expect(bodies[1]).toContain('"thoughtSignature":"skip_thought_signature_validator"');
    expect((await ledger()).map((r) => r.servedByFallback)).toEqual([false, false]);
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

  test("a primary that hangs past the call's timeout is served by the fallback", async () => {
    const hosts: string[] = [];
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      const u = String(url);
      hosts.push(new URL(u).host);
      if (u.includes("generativelanguage.googleapis.com"))
        // Never answers; only the timeout signal ends it.
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
        );
      const sse = [
        { type: "message_start", message: { usage: { input_tokens: 5 } } },
        {
          type: "content_block_delta",
          delta: { type: "text_delta", text: '{"name":"from the fallback"}' },
        },
        { type: "message_delta", usage: { output_tokens: 3 } },
      ]
        .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
        .join("");
      return Promise.resolve(new Response(sse, { status: 200 }));
    }) as typeof fetch;
    const started = Date.now();
    const res = await aiJson<{ name: string }>({
      orgId,
      feature: "resume_parse",
      system: "s",
      prompt: "p",
      timeoutMs: 300,
    });
    expect(res.ok && res.data.name).toBe("from the fallback");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hosts).toEqual(["generativelanguage.googleapis.com", "api.anthropic.com"]);
  });

  test("switched off by the super user, there is no third try even with an account", async () => {
    await db
      .update(organizations)
      .set({ aiThirdFallback: false })
      .where(eq(organizations.id, orgId));
    try {
      const hosts: string[] = [];
      globalThis.fetch = (async (url: string) => {
        hosts.push(new URL(String(url)).host);
        return new Response("{}", { status: 503 });
      }) as typeof fetch;
      expect((await step()).ok).toBe(false);
      expect(hosts).toEqual(["generativelanguage.googleapis.com", "api.anthropic.com"]);
    } finally {
      await db
        .update(organizations)
        .set({ aiThirdFallback: true })
        .where(eq(organizations.id, orgId));
    }
  });

  test("without a stored Vertex account or platform project there is no third try", async () => {
    const hosts = stubProviders(503);
    globalThis.fetch = (async (url: string) => {
      hosts.push(new URL(String(url)).host);
      return new Response("{}", { status: 503 });
    }) as typeof fetch;
    expect((await step()).ok).toBe(false);
    expect(hosts).toEqual(["generativelanguage.googleapis.com", "api.anthropic.com"]);
  });

  test("a saved Vertex AI account makes Vertex the main route for Gemini", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    await writeVoiceServiceAccount(orgId, {
      project: "test-project",
      location: "us-central1",
      serviceAccount: {
        client_email: `sa-${stamp}@test-project.iam.gserviceaccount.com`,
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      },
    });
    const hosts: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      hosts.push(u.host);
      if (u.host === "oauth2.googleapis.com")
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
      if (u.host === "aiplatform.googleapis.com") {
        expect(u.pathname).toContain("/projects/test-project/locations/global/");
        expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok");
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "from vertex" }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
          }),
        );
      }
      return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
    }) as typeof fetch;
    try {
      const res = await step();
      expect(res.ok && res.text).toBe("from vertex");
      // Never the API-key endpoint: the primary goes straight to Vertex AI.
      expect(hosts).toEqual(["oauth2.googleapis.com", "aiplatform.googleapis.com"]);
      expect(await ledger()).toEqual([
        { provider: "google", status: "ok", servedByFallback: false },
      ]);

      // Embeddings take the same route, at a regional location.
      hosts.length = 0;
      globalThis.fetch = (async (url: string) => {
        const u = new URL(String(url));
        hosts.push(u.host);
        expect(u.pathname).toEndWith(":batchEmbedContents");
        return new Response(
          JSON.stringify({ embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }] }),
        );
      }) as typeof fetch;
      const emb = await aiEmbed({ orgId, feature: "term_embed", texts: ["java", "kafka"] });
      expect(emb.ok && emb.vectors).toEqual([
        [0.1, 0.2],
        [0.3, 0.4],
      ]);
      expect(hosts).toEqual(["us-central1-aiplatform.googleapis.com"]);
    } finally {
      await db
        .delete(aiProviderCredentials)
        .where(
          and(
            eq(aiProviderCredentials.orgId, orgId),
            eq(aiProviderCredentials.provider, "google_vertex"),
          ),
        );
    }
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
