/** Label pass of the concept index (migration 0124): whole-phrase tokens. */
import { describe, expect, test } from "bun:test";

import { labelTokens } from "../src/server/candidates/concept-index.server";

describe("label tokens", () => {
  test("keeps joined technical names whole", () => {
    expect(labelTokens("CI/CD pipelines, C++ and Node.js.")).toEqual([
      "CI/CD",
      "pipelines",
      "C++",
      "and",
      "Node.js",
    ]);
  });
  test("drops accents and trailing punctuation, keeps case for abbreviations", () => {
    expect(labelTokens("Gestión ágil — RAN-")).toEqual(["Gestion", "agil", "RAN"]);
  });
});
