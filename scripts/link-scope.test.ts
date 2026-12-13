/**
 * Public links resolve to the one organisation their token belongs to
 * (src/server/link-scope.ts). Needs a migrated database (DATABASE_URL).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";

import { organizations, panelists } from "@db/schema";
import { db } from "../src/server/db";
import { linkOrg } from "../src/server/link-scope";
import { withSystem } from "../src/server/org-scope";

const stamp = Date.now();
const token = randomBytes(32).toString("hex");
let A = "";
let B = "";

beforeAll(async () => {
  await withSystem(async () => {
    const [a] = await db
      .insert(organizations)
      .values({ name: "Link A", slug: `link-a-${stamp}` } as never)
      .returning({ id: organizations.id });
    const [b] = await db
      .insert(organizations)
      .values({ name: "Link B", slug: `link-b-${stamp}` } as never)
      .returning({ id: organizations.id });
    A = a!.id;
    B = b!.id;
    await db.insert(panelists).values({
      orgId: B,
      fullName: "Pat B",
      email: `pat-${stamp}@link.test`,
      mobileTokenHash: createHash("sha256").update(token).digest("hex"),
    } as never);
  });
});

afterAll(async () => {
  await withSystem(async () => {
    for (const id of [A, B]) await db.delete(organizations).where(eq(organizations.id, id));
  });
});

test("a hashed token resolves to its organisation", async () => {
  expect(await linkOrg("panelistMobile", { token })).toBe(B);
});

test("unknown or malformed input resolves to nothing", async () => {
  expect(await linkOrg("panelistMobile", { token: "0".repeat(64) })).toBeNull();
  expect(await linkOrg("panelistMobile", { token: 42 })).toBeNull();
  expect(await linkOrg("panelistMobile", null)).toBeNull();
  expect(await linkOrg("job", { requisitionId: "not-a-uuid" })).toBeNull();
  expect(await linkOrg("offer", { token: "x".repeat(500) })).toBeNull();
});
