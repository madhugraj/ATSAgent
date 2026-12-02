import { afterEach, expect, test } from "bun:test";
import { isPasswordLocked } from "../src/server/password-lock";

afterEach(() => delete process.env["PASSWORD_LOCKED_EMAILS"]);

test("locks only listed emails, case-insensitively", () => {
  process.env["PASSWORD_LOCKED_EMAILS"] = " Recruiter@Pilot.test , other@x.test";
  expect(isPasswordLocked("recruiter@pilot.test")).toBe(true);
  expect(isPasswordLocked("OTHER@x.test")).toBe(true);
  expect(isPasswordLocked("admin@pilot.test")).toBe(false);
  expect(isPasswordLocked(null)).toBe(false);
});

test("nothing is locked when unset", () => {
  expect(isPasswordLocked("recruiter@pilot.test")).toBe(false);
});
