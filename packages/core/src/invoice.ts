/**
 * Invoice domain rules shared by device and server (pure, no I/O):
 * line totals with discount/tax, derived status, dashboard buckets.
 * The server recomputes totals from lines with this same code and never
 * trusts client-sent totals — one implementation, both sides.
 */
import { percentOfMinor, remainingMinor } from "./money";
import { dueState } from "./time";

export interface InvoiceLine {
  description: string;
  /** Quantity x1000 (250g = 250, 2 items = 2000) — fractional qty, no floats. */
  qtyMilli: number;
  unitPriceMinor: number;
}

export interface InvoiceTotals {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export function lineTotalMinor(line: InvoiceLine): number {
  if (!Number.isSafeInteger(line.qtyMilli) || line.qtyMilli <= 0) {
    throw new RangeError(`qtyMilli must be a positive integer, got ${line.qtyMilli}`);
  }
  if (!Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0) {
    throw new RangeError(`unitPriceMinor must be a non-negative integer, got ${line.unitPriceMinor}`);
  }
  const raw = (line.qtyMilli * line.unitPriceMinor) / 1000;
  return Math.sign(raw) * Math.round(Math.abs(raw));
}

/**
 * Totals: subtotal -> discount (bps of subtotal) -> tax (bps of the
 * discounted amount). Discount is capped at the subtotal so a total can
 * never go negative through discount alone.
 */
export function invoiceTotals(
  lines: readonly InvoiceLine[],
  discountBps = 0,
  taxBps = 0,
): InvoiceTotals {
  const subtotalMinor = lines.reduce((sum, line) => sum + lineTotalMinor(line), 0);
  const discountMinor = Math.min(subtotalMinor, percentOfMinor(subtotalMinor, discountBps));
  const taxMinor = percentOfMinor(subtotalMinor - discountMinor, taxBps);
  return {
    subtotalMinor,
    discountMinor,
    taxMinor,
    totalMinor: subtotalMinor - discountMinor + taxMinor,
  };
}

/** Stored status. `overdue` is derived, never stored (it changes with time). */
export type StoredInvoiceStatus = "draft" | "sent" | "paid" | "cancelled";
export type InvoiceStatus = StoredInvoiceStatus | "overdue";

export function derivedInvoiceStatus(input: {
  status: StoredInvoiceStatus;
  dueDay: string;
  today: string;
  totalMinor: number;
  paidMinor: number;
}): InvoiceStatus {
  if (input.status === "sent" && remainingMinor(input.totalMinor, input.paidMinor) > 0) {
    if (dueState(input.dueDay, input.today) === "overdue") return "overdue";
  }
  return input.status;
}

export function isPartiallyPaid(totalMinor: number, paidMinor: number): boolean {
  return paidMinor > 0 && remainingMinor(totalMinor, paidMinor) > 0;
}

export interface DashboardInvoice {
  status: StoredInvoiceStatus;
  dueDay: string;
  totalMinor: number;
  paidMinor: number;
}

export interface InvoiceDashboard {
  /** Payments received in the current month bucket (minor units). */
  monthIncomeMinor: number;
  /** Remaining on sent invoices not yet overdue. */
  dueMinor: number;
  /** Remaining on sent invoices past their due day. */
  overdueMinor: number;
  draftCount: number;
  overdueCount: number;
}

/**
 * Dashboard buckets from rows + this month's payments. The SQL stores do
 * the same aggregation in SQL for scale; this pure version is the spec
 * both are tested against.
 */
export function invoiceDashboard(
  invoices: readonly DashboardInvoice[],
  monthPaymentsMinor: readonly number[],
  today: string,
): InvoiceDashboard {
  const dashboard: InvoiceDashboard = {
    monthIncomeMinor: monthPaymentsMinor.reduce((sum, v) => sum + v, 0),
    dueMinor: 0,
    overdueMinor: 0,
    draftCount: 0,
    overdueCount: 0,
  };
  for (const invoice of invoices) {
    if (invoice.status === "draft") dashboard.draftCount += 1;
    if (invoice.status !== "sent") continue;
    const remaining = remainingMinor(invoice.totalMinor, invoice.paidMinor);
    if (remaining === 0) continue;
    if (dueState(invoice.dueDay, today) === "overdue") {
      dashboard.overdueMinor += remaining;
      dashboard.overdueCount += 1;
    } else {
      dashboard.dueMinor += remaining;
    }
  }
  return dashboard;
}
