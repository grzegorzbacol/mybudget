"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltip } from "./ChartTooltip";
import { AXIS_PROPS, CHART_COLORS, formatCompactPln } from "./chart-theme";

export interface PlanVsActualPoint {
  name: string;
  plan: number;
  actual: number;
}

/** Poziome słupki: plan (szary) obok wykonania (zielony) — łatwo zobaczyć, gdzie wyszło ponad plan. */
export function PlanVsActualChart({ data, planLabel = "Plan", actualLabel = "Wydano" }: { data: PlanVsActualPoint[]; planLabel?: string; actualLabel?: string }) {
  const height = Math.max(180, data.length * 44 + 40);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" barGap={2} barCategoryGap="30%" margin={{ top: 4, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid stroke={CHART_COLORS.grid} horizontal={false} />
        <XAxis type="number" {...AXIS_PROPS} tickFormatter={formatCompactPln} />
        <YAxis type="category" dataKey="name" {...AXIS_PROPS} width={120} tick={{ fontSize: 11, fill: "hsl(var(--foreground))" }} />
        <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.6 }} content={<ChartTooltip />} />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="plan" name={planLabel} fill={CHART_COLORS.plan} radius={[0, 4, 4, 0]} isAnimationActive={false} />
        <Bar dataKey="actual" name={actualLabel} fill={CHART_COLORS.income} radius={[0, 4, 4, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
