/** Rupee amounts in Indian digit grouping (₹1,10,00,000), for server-written text. */
export const rupees = (n: number | string | null | undefined): string =>
  n == null || Number.isNaN(Number(n))
    ? "—"
    : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/**
 * How people type an amount for a currency: rupees in lakhs ("18.5" = ₹18,50,000), every
 * other currency in whole units. `label` is the field suffix, e.g. "₹ L" or "EUR".
 */
export function amountUnit(currency: string | null | undefined): {
  factor: number;
  /** Field suffix, e.g. "₹ L" or "EUR". */
  label: string;
  /** Yearly-figure suffix, e.g. "₹ LPA" or "EUR". */
  annual: string;
  /** How the figure is said, e.g. "in lakhs per annum (₹ LPA)". */
  words: string;
  /** `words` plus an example, e.g. "in lakhs per annum (₹ LPA), e.g. 18.5". */
  hint: string;
} {
  return !currency || currency === "INR"
    ? {
        factor: 100_000,
        label: "₹ L",
        annual: "₹ LPA",
        words: "in lakhs per annum (₹ LPA)",
        hint: "in lakhs per annum (₹ LPA), e.g. 18.5",
      }
    : {
        factor: 1,
        label: currency,
        annual: currency,
        words: `in ${currency} per year`,
        hint: `in ${currency} per year, e.g. 52000`,
      };
}

/** An amount as typed (see `amountUnit`) → whole currency units, null when blank, NaN when invalid. */
export function toAmount(v: string, currency: string | null | undefined): number | null {
  const t = v.replace(/,/g, "").trim();
  if (!t) return null;
  const x = Number(t);
  return Number.isFinite(x) && x >= 0 ? Math.round(x * amountUnit(currency).factor) : Number.NaN;
}

/** A figure for a table cell: rupees in lakhs ("₹18.5 L"), every other currency in full. */
export function shortAmount(n: number | null | undefined, currency: string | null | undefined) {
  if (n == null) return "—";
  return !currency || currency === "INR"
    ? `₹${(n / 100_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} L`
    : money(n, currency);
}

const PER: Record<string, string> = {
  annual: " a year",
  monthly: " a month",
  daily: " a day",
  hourly: " an hour",
};

/**
 * An amount in its own currency for server-written text (docs/pay-terms-plan.md):
 * rupees keep Indian grouping (₹18,50,000); others use their own symbol or code
 * (€52,000, US$65, £550). `basis` adds " a year" / " an hour" when given.
 */
export function money(
  n: number | string | null | undefined,
  currency: string | null | undefined = "INR",
  basis?: string | null,
  opts?: { compact?: boolean },
): string {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  // A malformed or missing code falls back to the rupee, never throws.
  const cur = currency && /^[A-Z]{3}$/.test(currency) ? currency : "INR";
  const text =
    cur === "INR" && opts?.compact && v >= 10_000_000
      ? // Compact crores keep two decimals: ₹1.1 Cr must not read as ₹1 Cr.
        new Intl.NumberFormat("en-IN", {
          style: "currency",
          currency: "INR",
          maximumFractionDigits: 2,
          notation: "compact",
        }).format(v)
      : cur === "INR"
        ? rupees(v)
        : new Intl.NumberFormat("en-GB", {
            style: "currency",
            currency: cur,
            maximumFractionDigits: Number.isInteger(v) ? 0 : 2,
          }).format(v);
  return basis ? `${text}${PER[basis] ?? ""}` : text;
}
