"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltip } from "./ChartTooltip";
import { AXIS_PROPS, CHART_COLORS, GRID_PROPS, formatCompactPln } from "./chart-theme";

export interface MonthlyFlowPoint {
  label: string;
  income: number;
  expense: number;
  /** Czy miesiąc jest „pusty” (jeszcze nie nadszedł) — rysowany wyszarzony. */
  future?: boolean;
}

/** Słupki przychodów i wydatków miesiąc po miesiącu, jedna oś w złotych. */
export function MonthlyFlowChart({ data, height = 260, onSelect }: { data: MonthlyFlowPoint[]; height?: number; onSelect?: (index: number) => void }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} barGap={3} barCategoryGap="28%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="label" {...AXIS_PROPS} interval={0} />
        <YAxis {...AXIS_PROPS} tickFormatter={formatCompactPln} width={56} />
        <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.6 }} content={<ChartTooltip />} />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
        <Bar
          dataKey="income"
          name="Przychody"
          fill={CHART_COLORS.income}
          radius={[4, 4, 0, 0]}
          isAnimationActive={false}
          onClick={onSelect ? (_, index) => onSelect(index) : undefined}
          cursor={onSelect ? "pointer" : undefined}
        />
        <Bar
          dataKey="expense"
          name="Wydatki"
          fill={CHART_COLORS.expense}
          radius={[4, 4, 0, 0]}
          isAnimationActive={false}
          onClick={onSelect ? (_, index) => onSelect(index) : undefined}
          cursor={onSelect ? "pointer" : undefined}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
