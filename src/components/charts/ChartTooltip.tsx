"use client";

import { formatCurrency } from "@/lib/format";

interface TooltipItem {
  name?: string | number;
  value?: number | string;
  color?: string;
  dataKey?: string | number;
  payload?: Record<string, unknown>;
}

/**
 * Jedna wspólna dymkowa etykieta dla wszystkich wykresów: tytuł, kolorowa
 * kropka i kwota w złotych. Recharts przekazuje active/payload/label.
 */
export function ChartTooltip({
  active,
  payload,
  label,
  labelFormatter,
  valueFormatter = (value: number) => formatCurrency(value),
  extra,
}: {
  active?: boolean;
  payload?: TooltipItem[];
  label?: string | number;
  labelFormatter?: (label: string | number | undefined, payload?: TooltipItem[]) => React.ReactNode;
  valueFormatter?: (value: number, item: TooltipItem) => React.ReactNode;
  extra?: (payload: TooltipItem[]) => React.ReactNode;
}) {
  if (!active || !payload?.length) return null;
  const title = labelFormatter ? labelFormatter(label, payload) : label;
  return (
    <div className="min-w-[160px] rounded-lg border border-border/80 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-xl shadow-black/10">
      {title != null && title !== "" ? <p className="mb-1.5 font-semibold">{title}</p> : null}
      <ul className="space-y-1">
        {payload.map((item, index) => (
          <li key={`${String(item.dataKey ?? item.name)}-${index}`} className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden />
              <span className="truncate">{item.name}</span>
            </span>
            <span className="tnum font-semibold">{valueFormatter(Number(item.value) || 0, item)}</span>
          </li>
        ))}
      </ul>
      {extra ? <div className="mt-1.5 border-t border-border/60 pt-1.5 text-muted-foreground">{extra(payload)}</div> : null}
    </div>
  );
}
