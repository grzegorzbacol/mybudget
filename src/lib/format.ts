/** Accusative count for delete copy: 1 transakcję, 2 transakcje, 5 transakcji. */
export function formatTransactionDeleteCount(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 transakcję";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} transakcje`;
  return `${n} transakcji`;
}

/** Mianownik: 1 cel zalega, 2 cele zalegają, 5 celów zalega. */
export function formatGoalsBehind(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 cel zalega";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} cele zalegają`;
  return `${n} celów zalega`;
}

/** Dopełniacz liczby transakcji: 1 transakcja, 2 transakcje, 5 transakcji. */
export function formatTransactionCount(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 transakcja";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} transakcje`;
  return `${n} transakcji`;
}

/** "2026-12-06" → "6 gru 2026". Nie-daty zwraca bez zmian. */
export function formatDate(iso: string, locale = "pl-PL"): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const date = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

/** Jak formatDate, ale bez roku dla dat w bieżącym roku. */
export function formatDateShort(iso: string, now = new Date(), locale = "pl-PL"): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const date = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}

export function formatCurrency(
  amount: number,
  currency = "PLN",
  locale = "pl-PL"
): string {
  try {
    const n = Number(amount);
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number.isFinite(n) ? n : 0);
  } catch {
    return "—";
  }
}

export function formatNumber(amount: number, locale = "pl-PL"): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function parsePolishNumber(value: string): number {
  let normalized = value.replace(/\s/g, "");
  // Separator dziesiętny = ostatni z „,"/„."; wcześniejsze znaki to separatory tysięcy.
  if (normalized.lastIndexOf(",") > normalized.lastIndexOf(".")) {
    normalized = normalized.replace(/\./g, "");
    const idx = normalized.lastIndexOf(",");
    normalized = normalized.slice(0, idx).replace(/,/g, "") + "." + normalized.slice(idx + 1);
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(normalized)) {
    // Same kropki w grupach po 3 cyfry („1.500") to po polsku tysiące, nie ułamek.
    normalized = normalized.replace(/\./g, "");
  } else {
    normalized = normalized.replace(/,/g, "");
  }
  return parseFloat(normalized) || 0;
}

export function getMonthLabel(year: number, month: number): string {
  const date = new Date(year, month - 1, 1);
  return new Intl.DateTimeFormat("pl-PL", {
    month: "long",
    year: "numeric",
  }).format(date);
}

const BUDGET_TIMEZONE = "Europe/Warsaw";

export function getCurrentYearMonth(now = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: BUDGET_TIMEZONE,
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  if (!Number.isInteger(year) || !Number.isInteger(month)) {
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  }
  return { year, month };
}

/** Calendar date in Europe/Warsaw — do not use UTC ISO near midnight. */
export function todayIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUDGET_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) return now.toISOString().slice(0, 10);
  return `${year}-${month}-${day}`;
}
