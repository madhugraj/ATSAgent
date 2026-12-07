/**
 * Lists pay records not in their organisation's currency: pay is quoted in the
 * organisation's currency only, so these were created before that rule and
 * need their figures re-entered (or converted) by hand. Read-only.
 *
 * Run: bun --env-file=.env.local scripts/currency-audit.ts
 */
import { eq, ne } from "drizzle-orm";

import { offers, organizations, payZones, requisitions } from "@db/schema";
import { db } from "../src/server/db";

const reqs = await db
  .select({
    org: organizations.name,
    code: requisitions.code,
    currency: requisitions.payCurrency,
    org_currency: organizations.currency,
  })
  .from(requisitions)
  .innerJoin(organizations, eq(organizations.id, requisitions.orgId))
  .where(ne(requisitions.payCurrency, organizations.currency));
const offs = await db
  .select({
    org: organizations.name,
    offer: offers.id,
    currency: offers.currency,
    org_currency: organizations.currency,
  })
  .from(offers)
  .innerJoin(organizations, eq(organizations.id, offers.orgId))
  .where(ne(offers.currency, organizations.currency));
const zones = await db
  .select({
    org: organizations.name,
    zone: payZones.name,
    currency: payZones.currency,
    org_currency: organizations.currency,
  })
  .from(payZones)
  .innerJoin(organizations, eq(organizations.id, payZones.orgId))
  .where(ne(payZones.currency, organizations.currency));

console.log("Requisitions:", reqs.length, "Offers:", offs.length, "Pay zones:", zones.length);
for (const r of reqs)
  console.log(`requisition ${r.org} ${r.code}: ${r.currency} (org ${r.org_currency})`);
for (const o of offs)
  console.log(`offer ${o.org} ${o.offer}: ${o.currency} (org ${o.org_currency})`);
for (const z of zones)
  console.log(`zone ${z.org} ${z.zone}: ${z.currency} (org ${z.org_currency})`);
process.exit(0);
