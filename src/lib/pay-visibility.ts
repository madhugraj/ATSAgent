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

/**
 * What a requisition card shows for its budget: "Hidden" when the server
 * withheld pay from this person, "Not set" when there is no budget, else the
 * formatted amount — never a misleading ₹0.
 */
export function budgetLabel(
  r: { budget_ctc?: unknown; pay_hidden?: unknown },
  format: (amount: number) => string,
): string {
  if (payHidden(r)) return "Hidden";
  const n = Number(r.budget_ctc);
  return r.budget_ctc == null || !Number.isFinite(n) || n <= 0 ? "Not set" : format(n);
}
