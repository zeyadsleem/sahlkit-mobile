import { describe, expect, it } from "vitest";
import {
  addDaysToDayKey,
  arabicIncludes,
  dayKeyInTimeZone,
  derivedInvoiceStatus,
  diffDayKeys,
  formatMoney,
  invoiceDashboard,
  invoiceTotals,
  monthKeyInTimeZone,
  normalizeArabicSearch,
  normalizePhoneDigits,
  parseMoneyInput,
  percentOfMinor,
  searchArabic,
  toMinor,
  whatsappLink,
} from "../src/index";

describe("money: integer minor units, bps percentages", () => {
  it("converts and rounds half away from zero", () => {
    expect(toMinor(12.5)).toBe(1250);
    expect(toMinor(0.005)).toBe(1);
    expect(percentOfMinor(10_000, 1400)).toBe(1400); // 14% VAT
    expect(percentOfMinor(333, 1000)).toBe(33); // 10% of 3.33 = 0.333 -> 33
    expect(percentOfMinor(335, 1000)).toBe(34); // 33.5 -> 34
  });

  it("parses Arabic-Indic digits and Arabic separators", () => {
    expect(parseMoneyInput("١٢٥٠٫٥٠")).toBe(125050);
    expect(parseMoneyInput("1,250.50")).toBe(125050);
    expect(parseMoneyInput("1.250,50")).toBe(125050);
    expect(parseMoneyInput("1250")).toBe(125000);
    expect(parseMoneyInput("١٬٢٥٠")).toBe(125000);
    expect(parseMoneyInput("abc")).toBeNull();
    expect(parseMoneyInput("")).toBeNull();
  });

  it("formats via Intl currency", () => {
    expect(formatMoney(125050, { locale: "en-EG" })).toContain("1,250.50");
  });
});

describe("timezone: calendar days, not UTC slices", () => {
  it("Cairo day rolls over before UTC midnight", () => {
    // 2026-12-25T22:30:00Z is already 2026-12-26 in Africa/Cairo (UTC+2).
    const ts = Date.UTC(2026, 11, 25, 22, 30);
    expect(dayKeyInTimeZone(ts, "Africa/Cairo")).toBe("2026-12-26");
    expect(dayKeyInTimeZone(ts, "UTC")).toBe("2026-12-25");
    expect(monthKeyInTimeZone(Date.UTC(2026, 11, 31, 22, 30), "Africa/Cairo")).toBe("2027-01");
  });

  it("day-key arithmetic is pure calendar math", () => {
    expect(addDaysToDayKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDayKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(diffDayKeys("2026-12-25", "2027-01-01")).toBe(7);
  });
});

describe("arabic search normalization", () => {
  it("matches ة/ه, hamza, diacritics, tatweel and Arabic digits", () => {
    expect(normalizeArabicSearch("مَدْرَسَةُ النُّور")).toBe("مدرسه النور");
    expect(arabicIncludes("فاتورة شركة الأمل", "شركه الامل")).toBe(true);
    expect(arabicIncludes("عميل ١٢٣", "123")).toBe(true);
    expect(arabicIncludes("عسل نحـــل طبيعي", "نحل")).toBe(true);
    expect(arabicIncludes("فاتورة", "حجز")).toBe(false);
  });

  it("ranks prefix matches first", () => {
    const items = ["شركة النور للتجارة", "النور", "مكتبة النور الحديثة"];
    expect(searchArabic(items, "النور", (s) => s)[0]).toBe("النور");
    expect(searchArabic(items, "", (s) => s)).toHaveLength(3);
  });

  it("normalizes Egyptian phones for wa.me", () => {
    expect(normalizePhoneDigits("0100 123 4567")).toBe("201001234567");
    expect(normalizePhoneDigits("+20 100 123 4567")).toBe("201001234567");
    expect(normalizePhoneDigits("00201001234567")).toBe("201001234567");
    expect(normalizePhoneDigits("123")).toBe("");
    expect(whatsappLink("01001234567", "أهلا")).toContain("https://wa.me/201001234567?text=");
  });
});

describe("invoice totals + derived status + dashboard", () => {
  it("discount then tax on the discounted amount, fractional qty", () => {
    // 2 x 500.00 + 0.25kg x 200.00 = 1050.00; -10% = 945.00; +14% = 1077.30
    const totals = invoiceTotals(
      [
        { description: "خدمة", qtyMilli: 2000, unitPriceMinor: 50_000 },
        { description: "عسل 250g", qtyMilli: 250, unitPriceMinor: 20_000 },
      ],
      1000,
      1400,
    );
    expect(totals).toEqual({
      subtotalMinor: 105_000,
      discountMinor: 10_500,
      taxMinor: 13_230,
      totalMinor: 107_730,
    });
  });

  it("overdue is derived from sent + past due + remaining", () => {
    const base = { dueDay: "2026-12-20", today: "2026-12-25", totalMinor: 1000 };
    expect(derivedInvoiceStatus({ ...base, status: "sent", paidMinor: 0 })).toBe("overdue");
    expect(derivedInvoiceStatus({ ...base, status: "sent", paidMinor: 1000 })).toBe("sent");
    expect(derivedInvoiceStatus({ ...base, status: "draft", paidMinor: 0 })).toBe("draft");
    expect(derivedInvoiceStatus({ ...base, status: "paid", paidMinor: 1000 })).toBe("paid");
  });

  it("dashboard buckets income / due / overdue", () => {
    const dashboard = invoiceDashboard(
      [
        { status: "sent", dueDay: "2026-12-30", totalMinor: 1000, paidMinor: 400 },
        { status: "sent", dueDay: "2026-12-01", totalMinor: 2000, paidMinor: 0 },
        { status: "draft", dueDay: "2026-12-01", totalMinor: 500, paidMinor: 0 },
        { status: "paid", dueDay: "2026-12-01", totalMinor: 700, paidMinor: 700 },
      ],
      [400, 700],
      "2026-12-25",
    );
    expect(dashboard).toEqual({
      monthIncomeMinor: 1100,
      dueMinor: 600,
      overdueMinor: 2000,
      draftCount: 1,
      overdueCount: 1,
    });
  });
});
