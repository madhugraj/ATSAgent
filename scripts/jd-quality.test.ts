import { describe, expect, test } from "bun:test";
import { jdIncompleteReason } from "../src/lib/jd-quality";

describe("jdIncompleteReason", () => {
  test("a JD with duties and must-haves passes", () => {
    expect(
      jdIncompleteReason({ responsibilities: "- Run the plant", must_have: ["SCADA"] }),
    ).toBeNull();
  });
  test("a proposal parsed into empty fields is refused", () => {
    expect(jdIncompleteReason({ responsibilities: "", must_have: [] })).toContain(
      "responsibilities or must-have skills",
    );
  });
  test("blank skills do not count as must-haves", () => {
    expect(jdIncompleteReason({ responsibilities: "- Do things", must_have: ["  "] })).toContain(
      "must-have skills",
    );
  });
  test("missing fields are refused", () => {
    expect(jdIncompleteReason({})).not.toBeNull();
  });
});
