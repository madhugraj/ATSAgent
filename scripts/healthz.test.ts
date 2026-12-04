import { describe, expect, test } from "bun:test";
import { routeGroup } from "../src/server/http-metrics";

describe("/healthz probe endpoint", () => {
  test("answers ok without touching SSR or the database", async () => {
    const server = (await import("../src/server")).default;
    const res = await server.fetch(new Request("http://localhost/healthz"), {}, {});
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("a rollout's worth of probes (all keyed 'unknown') is never rate-limited", async () => {
    const server = (await import("../src/server")).default;
    for (let i = 0; i < 120; i++) {
      const res = await server.fetch(new Request("http://localhost/healthz"), {}, {});
      expect(res.status).toBe(200);
    }
  });

  test("probe traffic is not counted as page load", () => {
    expect(routeGroup("/healthz")).toBe("static");
  });
});
