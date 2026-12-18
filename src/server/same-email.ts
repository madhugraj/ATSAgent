import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * The column holds exactly this value (an e-mail address, an inbox name),
 * case ignored. Never `ilike(col,
 * email)`: there the address is a LIKE pattern, so an "_" in someone's
 * address matches any character (john_doe@ would match john.doe@).
 */
export function sameEmail(col: AnyPgColumn, email: string): SQL {
  return sql`lower(${col}) = lower(${email})`;
}
