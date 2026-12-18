/**
 * Who sees a requisition's budget and pay band (client-safe half; the rule
 * itself is enforced in src/server/pay-visibility.server.ts).
 *
 * The server sends `budget_ctc`, `ctc_band_min` and `ctc_band_max` as null and
 * `pay_hidden: true` to everyone else, so the browser only needs the flag.
 */
export const PAY_HIDDEN_NOTE = "Pay band visible to the role's owner and approvers";

/** True when the server withheld this requisition's budget and pay band from the caller. */
export function payHidden(r: unknown): boolean {
  return Boolean(r && typeof r === "object" && (r as { pay_hidden?: unknown }).pay_hidden);
}
