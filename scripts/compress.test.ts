import { expect, test } from "bun:test";
import { gunzipSync } from "node:zlib";

import { compressResponse, shouldCompress } from "../src/server/compress";

const req = (enc = "gzip, deflate, br", method = "GET") =>
  new Request("http://x/", { method, headers: { "accept-encoding": enc } });
const json = (body: string, extra: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": "application/json", ...extra } });

test("JSON is gzipped and decompresses to the exact same bytes", async () => {
  const body = JSON.stringify(
    Array.from({ length: 2000 }, (_, i) => ({
      id: i,
      name: `Candidate ${i}`,
      skills: ["react", "sql"],
    })),
  );
  const out = compressResponse(req(), json(body));
  expect(out.headers.get("content-encoding")).toBe("gzip");
  expect(out.headers.get("vary")).toContain("Accept-Encoding");
  const zipped = new Uint8Array(await out.arrayBuffer());
  expect(zipped.length).toBeLessThan(body.length / 5);
  expect(gunzipSync(zipped).toString("utf8")).toBe(body);
});

test("left alone: no gzip support, HEAD, small, streams, already encoded, 304", () => {
  const big = "x".repeat(5000);
  expect(shouldCompress(req("identity"), json(big))).toBe(false);
  expect(shouldCompress(req("gzip", "HEAD"), json(big))).toBe(false);
  expect(shouldCompress(req(), json("{}", { "content-length": "2" }))).toBe(false);
  expect(
    shouldCompress(req(), new Response(big, { headers: { "content-type": "text/event-stream" } })),
  ).toBe(false);
  expect(
    shouldCompress(
      req(),
      new Response(big, { headers: { "content-type": "application/x-ndjson" } }),
    ),
  ).toBe(false);
  expect(shouldCompress(req(), json(big, { "content-encoding": "br" }))).toBe(false);
  expect(shouldCompress(req(), new Response(null, { status: 304 }))).toBe(false);
  expect(
    shouldCompress(req(), new Response(big, { headers: { "content-type": "application/pdf" } })),
  ).toBe(false);
});

test("HTML and JavaScript are compressed", () => {
  const big = "<p>x</p>".repeat(500);
  expect(
    shouldCompress(
      req(),
      new Response(big, { headers: { "content-type": "text/html; charset=utf-8" } }),
    ),
  ).toBe(true);
  expect(
    shouldCompress(req(), new Response(big, { headers: { "content-type": "text/javascript" } })),
  ).toBe(true);
});
