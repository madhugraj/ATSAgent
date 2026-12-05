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
