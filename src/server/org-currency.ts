import { eq } from "drizzle-orm";

import { organizations } from "@db/schema";
import { db } from "./db";

/** The organisation's reporting currency — the one server-side reference for text that quotes money. */
export async function orgCurrency(orgId: string): Promise<string> {
  const [o] = await db
    .select({ currency: organizations.currency })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return o?.currency && /^[A-Z]{3}$/.test(o.currency) ? o.currency : "INR";
}
