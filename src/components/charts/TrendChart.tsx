"use client";

import { Area, AreaChart, CartesianGrid, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltip } from "./ChartTooltip";
import { AXIS_PROPS, CHART_COLORS, GRID_PROPS, formatCompactPln } from "./chart-theme";

export interface TrendSeries {
  key: string;
  name: string;
  color: string;
  /** Wypełnienie pod linią (dla jednej, głównej serii). */
  area?: boolean;
  dashed?: boolean;
}

/** Linie w czasie z jedną osią w złotych; opcjonalnie delikatne wypełnienie. */
export function TrendChart({
  data,
  series,
  height = 240,
  labelKey = "label",
  labelFormatter,
}: {
  data: Array<Record<string, number | string>>;
  series: TrendSeries[];
  height?: number;
  labelKey?: string;
  labelFormatter?: (label: string | number | undefined) => React.ReactNode;
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        <defs>
          {series
            .filter((s) => s.area)
            .map((s) => (
              <linearGradient key={s.key} id={`trend-fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
              </linearGradient>
            ))}
        </defs>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey={labelKey} {...AXIS_PROPS} />
        <YAxis {...AXIS_PROPS} tickFormatter={formatCompactPln} width={56} />
        <Tooltip content={<ChartTooltip labelFormatter={labelFormatter} />} cursor={{ stroke: CHART_COLORS.axis }} />
        {series.length > 1 ? <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8 }} /> : null}
        {series.map((s) =>
          s.area ? (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.name}
              stroke={s.color}
              strokeWidth={2}
              fill={`url(#trend-fill-${s.key})`}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "hsl(var(--card))" }}
              isAnimationActive={false}
            />
          ) : (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.name}
              stroke={s.color}
              strokeWidth={2}
              strokeDasharray={s.dashed ? "5 4" : undefined}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "hsl(var(--card))" }}
              isAnimationActive={false}
            />
          )
        )}
      </AreaChart>
    </ResponsiveContainer>
  );
}
