import { expect, test } from "bun:test";

import { serverFnName } from "../src/server/http-metrics";

const id = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

test("server-fn log name is decoded from the id", () => {
  const path = `/_serverFn/${id({ file: "/src/lib/queries.functions.ts?tss-serverfn-split", export: "listCandidates_createServerFn_handler" })}`;
  expect(serverFnName(path)).toBe("queries.listCandidates");
  expect(serverFnName("/_serverFn/not*valid")).toBeUndefined();
  expect(serverFnName(`/_serverFn/${id({ file: 1 })}`)).toBeUndefined();
  expect(serverFnName("/candidates")).toBeUndefined();
});

test("production hash ids are named from the build's map", async () => {
  const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const hash = "a".repeat(64);
  mkdirSync(".output/server", { recursive: true });
  writeFileSync(".output/server/server-fn-names.json", JSON.stringify({ [hash]: "org.myOrg" }));
  try {
    const { serverFnName: fresh } = await import(`../src/server/http-metrics?bust=${Date.now()}`);
    expect(fresh(`/_serverFn/${hash}`)).toBe("org.myOrg");
    expect(fresh(`/_serverFn/${"b".repeat(64)}`)).toBeUndefined();
  } finally {
    rmSync(".output/server/server-fn-names.json");
  }
});
