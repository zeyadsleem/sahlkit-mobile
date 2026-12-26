/**
 * Money helpers — the Fatoraty/Wasl lesson: money is integer minor units
 * (piasters/cents) end to end in storage and on the wire; decimal amounts
 * exist only at the edges (user input, formatting). Percentages travel as
 * integer basis points (100 bps = 1%) so discount/tax math never floats.
 */

export const DEFAULT_CURRENCY = "EGP";
/** Minor units per major unit exponent (EGP/USD/EUR = 2, KWD = 3, JPY = 0). */
export const CURRENCY_EXPONENTS: Record<string, number> = {
  EGP: 2, USD: 2, EUR: 2, SAR: 2, AED: 2, KWD: 3, BHD: 3, OMR: 3, JPY: 0,
};

export function currencyExponent(currency = DEFAULT_CURRENCY): number {
  return CURRENCY_EXPONENTS[currency.toUpperCase()] ?? 2;
}

function assertMinor(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer of minor units, got ${value}`);
  }
  return value;
}

/** Decimal major amount (e.g. 12.5 EGP) -> integer minor units (1250). */
export function toMinor(amount: number, currency = DEFAULT_CURRENCY): number {
  if (!Number.isFinite(amount)) throw new RangeError(`amount must be finite, got ${amount}`);
  const factor = 10 ** currencyExponent(currency);
  return assertMinor(Math.round(amount * factor), "amount");
}

/** Integer minor units -> decimal major amount for display edges only. */
export function fromMinor(minor: number, currency = DEFAULT_CURRENCY): number {
  const factor = 10 ** currencyExponent(currency);
  return assertMinor(minor, "minor") / factor;
}

export function addMinor(...values: number[]): number {
  return assertMinor(values.reduce((sum, v) => sum + assertMinor(v, "minor"), 0), "sum");
}

export function subMinor(a: number, b: number): number {
  return assertMinor(assertMinor(a, "a") - assertMinor(b, "b"), "difference");
}

/** Remaining balance, never negative (overpayment is rejected before this). */
export function remainingMinor(totalMinor: number, paidMinor: number): number {
  return Math.max(0, subMinor(totalMinor, paidMinor));
}

/**
 * Percentage of a minor amount, percentage given in basis points.
 * Rounds half away from zero — the single rounding rule for discount/tax.
 */
export function percentOfMinor(minor: number, bps: number): number {
  assertMinor(minor, "minor");
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 100_000) {
    throw new RangeError(`bps must be an integer in [0, 100000], got ${bps}`);
  }
  const raw = (minor * bps) / 10_000;
  return assertMinor(Math.sign(raw) * Math.round(Math.abs(raw)), "percent");
}

/** User-typed percent (e.g. "14" or "2.5") -> basis points, or null. */
export function percentToBps(percent: number): number {
  if (!Number.isFinite(percent) || percent < 0 || percent > 1000) {
    throw new RangeError(`percent out of range: ${percent}`);
  }
  return Math.round(percent * 100);
}

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_ARABIC_INDIC = "۰۱۲۳۴۵۶۷۸۹";

/** Arabic-Indic / Eastern digits -> Latin digits; other chars untouched. */
export function latinDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (ch) => {
    const a = ARABIC_INDIC.indexOf(ch);
    if (a >= 0) return String(a);
    return String(EASTERN_ARABIC_INDIC.indexOf(ch));
  });
}

/**
 * Parse a user-typed money amount into minor units. Accepts Arabic-Indic
 * digits, the Arabic decimal separator (٫), thousands separators (٬ , .)
 * and a plain dot/comma decimal. Returns null for anything unparseable —
 * never NaN, never a silent 0.
 */
export function parseMoneyInput(
  input: string,
  currency = DEFAULT_CURRENCY,
): number | null {
  let s = latinDigits(input).trim().replace(/[\s_]/g, "").replace(/٬/g, ",");
  if (!s) return null;
  s = s.replace(/٫/g, ".");
  // "1,250.50" / "1.250,50" / "1250,50" / "1,250" — decide the decimal mark:
  // the last separator followed by 1..exponent digits is decimal; the rest
  // are thousands separators.
  const exponent = currencyExponent(currency);
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  const lastSep = Math.max(lastDot, lastComma);
  if (lastSep >= 0) {
    const tail = s.slice(lastSep + 1);
    if (/^\d+$/.test(tail) && tail.length <= Math.max(exponent, 1) && exponent > 0) {
      s = `${s.slice(0, lastSep).replace(/[.,]/g, "")}.${tail}`;
    } else {
      s = s.replace(/[.,]/g, "");
    }
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const value = Number(s);
  if (!Number.isFinite(value)) return null;
  try {
    return toMinor(value, currency);
  } catch {
    return null;
  }
}

/** Locale-aware money formatting from minor units (Intl, no hand-rolled). */
export function formatMoney(
  minor: number,
  opts: { currency?: string; locale?: string } = {},
): string {
  const currency = (opts.currency ?? DEFAULT_CURRENCY).toUpperCase();
  return new Intl.NumberFormat(opts.locale ?? "ar-EG", {
    style: "currency",
    currency,
    minimumFractionDigits: currencyExponent(currency),
    maximumFractionDigits: currencyExponent(currency),
  }).format(fromMinor(minor, currency));
}
