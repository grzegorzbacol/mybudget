/**
 * Wspólne ustawienia wykresów (Recharts). Kolory serii czytane są z CSS
 * (--chart-1…8), więc tryb ciemny ma własne, zwalidowane kroki.
 * Kolejność serii jest stała — kolor „należy” do pozycji na liście, nie do rangi.
 */
export const CHART_SERIES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
] as const;

export const CHART_COLORS = {
  income: "var(--chart-income)",
  expense: "var(--chart-expense)",
  plan: "var(--chart-plan)",
  balance: "var(--chart-balance)",
  grid: "var(--chart-grid)",
  axis: "var(--chart-axis)",
  ink: "var(--chart-ink)",
  other: "var(--chart-plan)",
} as const;

export function seriesColor(index: number): string {
  return CHART_SERIES[Math.max(0, Math.min(CHART_SERIES.length - 1, index))];
}

/** Maksymalna liczba serii z własnym kolorem; reszta składa się do „Inne”. */
export const MAX_SERIES = 7;

export interface NamedValue {
  name: string;
  value: number;
  color?: string;
  /** Opcjonalny identyfikator (np. kategorii) do nawigacji. */
  id?: string;
}

/**
 * Składa ogon listy do jednej pozycji „Inne”, żeby wykres nie miał
 * więcej kolorów, niż da się odróżnić. Kolory przydziela po kolei.
 */
export function foldSeries(items: NamedValue[], max = MAX_SERIES, otherLabel = "Inne"): NamedValue[] {
  const sorted = [...items].filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  if (sorted.length <= max) {
    return sorted.map((item, index) => ({ ...item, color: item.color ?? seriesColor(index) }));
  }
  const head = sorted.slice(0, max - 1).map((item, index) => ({ ...item, color: item.color ?? seriesColor(index) }));
  const tail = sorted.slice(max - 1);
  const other = tail.reduce((sum, item) => sum + item.value, 0);
  return [...head, { name: `${otherLabel} (${tail.length})`, value: other, color: CHART_COLORS.other }];
}

/** 12 345,67 zł → „12,3 tys.”; osie wykresów nie potrzebują groszy. */
export function formatCompactPln(value: number): string {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toLocaleString("pl-PL", { maximumFractionDigits: 1 })} mln`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toLocaleString("pl-PL", { maximumFractionDigits: abs >= 10_000 ? 0 : 1 })} tys.`;
  return `${sign}${abs.toLocaleString("pl-PL", { maximumFractionDigits: 0 })}`;
}

export function percentOf(value: number, total: number): number {
  if (!total) return 0;
  return (value / total) * 100;
}

export function formatPercent(value: number, digits = 0): string {
  return `${value.toLocaleString("pl-PL", { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
}

export const MONTH_SHORT = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];
export const MONTH_LONG = [
  "Styczeń",
  "Luty",
  "Marzec",
  "Kwiecień",
  "Maj",
  "Czerwiec",
  "Lipiec",
  "Sierpień",
  "Wrzesień",
  "Październik",
  "Listopad",
  "Grudzień",
];

/** Wspólne właściwości osi: cienka, szara, bez linii pomocniczych. */
export const AXIS_PROPS = {
  tickLine: false,
  axisLine: false,
  tick: { fontSize: 11, fill: CHART_COLORS.ink },
} as const;

export const GRID_PROPS = {
  stroke: CHART_COLORS.grid,
  vertical: false,
  strokeDasharray: undefined,
} as const;

/** Realizacja planu: < 85 % spokojnie, 85–100 % uwaga, > 100 % przekroczenie. */
export function realizationTone(percent: number): "success" | "warning" | "destructive" | "neutral" {
  if (!Number.isFinite(percent) || percent <= 0) return "neutral";
  if (percent > 100.001) return "destructive";
  if (percent >= 85) return "warning";
  return "success";
}
