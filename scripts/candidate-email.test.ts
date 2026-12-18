import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { candidateEmailProblem } from "../src/lib/candidates/email";

// Recruiter test TC-52: "qa-auto-bad" was saved as a candidate's e-mail.
describe("candidate e-mail check", () => {
  test("refuses addresses without an @ and a dotted domain", () => {
    for (const bad of ["qa-auto-bad", "abc", "a@b", "a b@c.com", "@example.com", ""])
      expect(candidateEmailProblem(bad)).not.toBeNull();
  });
  test("accepts ordinary addresses, trimming spaces", () => {
    for (const ok of ["priya@example.com", " priya.java+qa@mail.example.co.in "])
      expect(candidateEmailProblem(ok)).toBeNull();
  });
  test("the form and the server both apply it", () => {
    expect(readFileSync("src/routes/candidates.index.tsx", "utf8")).toContain(
      "candidateEmailProblem(form.email)",
    );
    expect(readFileSync("src/lib/candidates.functions.ts", "utf8")).toContain(
      "regex(CANDIDATE_EMAIL_RE, CANDIDATE_EMAIL_MESSAGE)",
    );
  });
});
