/**
 * Live model lists (Integrations → AI model): the provider's own list for the
 * organisation's key, chat models only, newest first. Provider HTTP is stubbed.
 */
import { afterEach, expect, mock, test } from "bun:test";

mock.module("../src/server/db", () => ({ db: { __dbMockMarker: true } }));
const { listProviderModels } = await import("../src/lib/ai-gateway.server");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const stub = (body: unknown) => {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as never;
};

test("OpenAI: chat models only, newest first", async () => {
  stub({
    data: [
      { id: "gpt-old", created: 1_600_000_000 },
      { id: "text-embedding-3-large", created: 1_800_000_000 },
      { id: "gpt-new", created: 1_700_000_000 },
      { id: "gpt-realtime", created: 1_750_000_000 },
    ],
  });
  expect((await listProviderModels("openai", "k-openai")).map((m) => m.id)).toEqual([
    "gpt-new",
    "gpt-old",
  ]);
});

test("Gemini: generateContent models, no embeddings or speech", async () => {
  stub({
    models: [
      { name: "models/gemini-3.5-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.8-flash-tts", supportedGenerationMethods: ["generateContent"] },
    ],
  });
  expect((await listProviderModels("google", "k-google")).map((m) => m.id)).toEqual([
    "gemini-3.8-flash",
    "gemini-3.5-flash",
  ]);
});

test("no key or an unreachable provider gives an empty list", async () => {
  expect(await listProviderModels("anthropic", null)).toEqual([]);
  globalThis.fetch = (async () => new Response("no", { status: 401 })) as never;
  expect(await listProviderModels("anthropic", "bad-key")).toEqual([]);
});
