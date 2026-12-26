/**
 * Arabic local search — the Beeking lesson: instant search must match the
 * way people actually type Arabic (ة/ه, ي/ى, hamza forms, diacritics,
 * Arabic-Indic digits), not exact bytes. Normalization is applied to both
 * the stored search key and the query, so matching is a plain substring /
 * token check over normalized text — fast enough on-device, no FTS needed
 * at template scale (documented upgrade path: SQLite FTS5 with the same
 * normalized column).
 */
import { latinDigits } from "./money";

const DIACRITICS = /[ً-ٰٟۖ-ۭ]/g; // harakat + Quranic marks
const TATWEEL = /ـ/g;

/** Normalize Arabic (and mixed) text for search comparison. */
export function normalizeArabicSearch(input: string): string {
  return latinDigits(input)
    .replace(DIACRITICS, "")
    .replace(TATWEEL, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ء/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Token search: every query token must appear in the haystack (normalized).
 * Empty query matches everything (list default).
 */
export function arabicIncludes(haystack: string, query: string): boolean {
  const needle = normalizeArabicSearch(query);
  if (!needle) return true;
  const hay = normalizeArabicSearch(haystack);
  return needle.split(" ").every((token) => hay.includes(token));
}

/**
 * Rank for instant search: exact-prefix beats word-prefix beats substring;
 * non-matches return -1. Higher is better; stable sort keeps recency order
 * inside a rank.
 */
export function arabicSearchRank(haystack: string, query: string): number {
  const needle = normalizeArabicSearch(query);
  if (!needle) return 0;
  const hay = normalizeArabicSearch(haystack);
  let score = 0;
  for (const token of needle.split(" ")) {
    if (!hay.includes(token)) return -1;
    if (hay.startsWith(token)) score += 4;
    else if (hay.split(" ").some((word) => word.startsWith(token))) score += 2;
    else score += 1;
  }
  return score;
}

/** Filter + rank a local list by Arabic search over a text extractor. */
export function searchArabic<T>(
  items: readonly T[],
  query: string,
  textOf: (item: T) => string,
): T[] {
  if (!normalizeArabicSearch(query)) return [...items];
  return items
    .map((item, index) => ({ item, index, rank: arabicSearchRank(textOf(item), query) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * Phone -> international digits for wa.me. Egyptian numbers are the
 * template default: a leading 0 becomes country code 20; an explicit
 * country code (with or without +/00) is preserved. Returns "" when the
 * input has too few digits to be a phone.
 */
export function normalizePhoneDigits(
  phone: string,
  defaultCountryCode = "20",
): string {
  let digits = latinDigits(phone).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = defaultCountryCode + digits.slice(1);
  return digits.length >= 10 ? digits : "";
}

/** Ready-to-tap WhatsApp link (no provider account, no bulk sending). */
export function whatsappLink(phone: string, message: string): string {
  const digits = normalizePhoneDigits(phone);
  if (!digits) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
