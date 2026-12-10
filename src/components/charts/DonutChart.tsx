"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartTooltip } from "./ChartTooltip";
import { foldSeries, formatCompactPln, formatPercent, percentOf, type NamedValue } from "./chart-theme";

/**
 * Pierścień z sumą w środku i legendą obok (nazwa · kwota · procent) —
 * dokładnie jak „Struktura przychodów / wydatków” na makiecie.
 */
export function DonutChart({
  data,
  centerLabel,
  centerValue,
  height = 220,
  legend = "side",
  maxSeries,
  onSelect,
  className,
}: {
  data: NamedValue[];
  centerLabel?: string;
  centerValue?: number;
  height?: number;
  legend?: "side" | "below" | "none";
  maxSeries?: number;
  onSelect?: (item: NamedValue) => void;
  className?: string;
}) {
  const series = foldSeries(data, maxSeries);
  const total = series.reduce((sum, item) => sum + item.value, 0);
  const center = centerValue ?? total;

  if (series.length === 0) {
    return (
      <div className="flex min-h-[160px] items-center justify-center text-sm text-muted-foreground">Brak danych.</div>
    );
  }

  const legendList = (
    <ul className={cn("min-w-0 space-y-1.5 text-sm", legend === "below" && "grid grid-cols-1 gap-x-4 sm:grid-cols-2")}>
      {series.map((item) => {
        const pct = percentOf(item.value, total);
        const Row = onSelect ? "button" : "div";
        return (
          <li key={item.name}>
            <Row
              type={onSelect ? "button" : undefined}
              onClick={onSelect ? () => onSelect(item) : undefined}
              className={cn(
                "flex w-full items-start gap-2 rounded-md text-left",
                onSelect && "transition-colors hover:bg-muted/60 -mx-1 px-1 py-0.5"
              )}
            >
              <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium leading-5">{item.name}</span>
                <span className="tnum block text-xs text-muted-foreground">
                  {formatCurrency(item.value)} · {formatPercent(pct)}
                </span>
              </span>
            </Row>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className={cn("flex flex-col gap-3", legend === "side" && "sm:flex-row sm:items-center", className)}>
      <div className={cn("relative mx-auto w-full", legend === "side" ? "sm:w-1/2" : "max-w-[260px]")} style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={series}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius="62%"
              outerRadius="92%"
              paddingAngle={2}
              stroke="hsl(var(--card))"
              strokeWidth={2}
              isAnimationActive={false}
              onClick={onSelect ? (_, index) => onSelect(series[index]) : undefined}
              cursor={onSelect ? "pointer" : undefined}
            >
              {series.map((item) => (
                <Cell key={item.name} fill={item.color} />
              ))}
            </Pie>
            <Tooltip
              content={
                <ChartTooltip
                  labelFormatter={() => null}
                  valueFormatter={(value) => `${formatCurrency(value)} · ${formatPercent(percentOf(value, total))}`}
                />
              }
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-lg font-bold leading-tight sm:text-xl">{formatCompactPln(center)}</span>
          {centerLabel ? <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{centerLabel}</span> : null}
        </div>
      </div>
      {legend !== "none" ? <div className={cn("min-w-0", legend === "side" && "sm:w-1/2")}>{legendList}</div> : null}
    </div>
  );
}
