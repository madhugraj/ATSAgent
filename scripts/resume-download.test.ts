import { describe, expect, test } from "bun:test";
import { fetchAndDownloadResume } from "../src/lib/resume-download";

describe("fetchAndDownloadResume", () => {
  test("a rejected request becomes a message, not silence", async () => {
    const errors: string[] = [];
    await fetchAndDownloadResume(
      () => Promise.reject(new Error("pod restarted")),
      (m) => errors.push(m),
    );
    expect(errors).toEqual(["The CV could not be downloaded right now. Please try again."]);
  });

  test("a server refusal shows the server's message", async () => {
    const errors: string[] = [];
    await fetchAndDownloadResume(
      async () => ({
        ok: false as const,
        error: "No original CV file is stored for this candidate.",
      }),
      (m) => errors.push(m),
    );
    expect(errors).toEqual(["No original CV file is stored for this candidate."]);
  });
});
