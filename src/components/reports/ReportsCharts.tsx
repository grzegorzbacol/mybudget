"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, PiggyBank, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import {
  CHART_COLORS,
  ChartCard,
  DonutChart,
  PlanVsActualChart,
  RealizationBar,
  TrendChart,
  MONTH_SHORT,
  formatPercent,
  percentOf,
  seriesColor,
} from "@/components/charts";
import { formatCurrency, getMonthLabel } from "@/lib/format";
import { spendingByGroup } from "@/lib/analytics";
import type { MonthlyReport } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ReportsChartsProps {
  report: MonthlyReport;
}

export function ReportsCharts({ report }: ReportsChartsProps) {
  const spentRows = report.byCategory.filter((c) => c.spent > 0.004);
  const totalSpent = spentRows.reduce((sum, c) => sum + c.spent, 0);
  const totalAllocated = report.byCategory.reduce((sum, c) => sum + c.allocated, 0);
  const income = Number(report.income ?? 0);
  const net = income - totalSpent;
  const savingsRate = income > 0 ? ((income - totalSpent) / income) * 100 : 0;

  const groups = spendingByGroup(report.byCategory.map((c) => ({ groupName: c.groupName, spent: c.spent, color: c.color })));
  const groupData = groups.map((g) => ({ name: g.name, value: g.size }));

  const planned = report.byCategory.filter((c) => c.allocated > 0.004 || c.spent > 0.004);
  const compareData = [...planned]
    .sort((a, b) => Math.max(b.allocated, b.spent) - Math.max(a.allocated, a.spent))
    .slice(0, 10)
    .map((c) => ({ name: c.categoryName, plan: c.allocated, actual: c.spent }));

  const daysInMonth = report.daysInMonth ?? 30;
  const today = report.today ?? 0;
  const lastDay = today > 0 ? today : daysInMonth;
  const paceData = (report.daily ?? []).slice(0, lastDay).map((row) => ({
    label: String(row.day),
    cumulative: row.cumulative,
    plan: totalAllocated > 0 ? (totalAllocated * row.day) / daysInMonth : 0,
  }));
  const pacePlanToday = totalAllocated > 0 ? (totalAllocated * lastDay) / daysInMonth : 0;
  const cumulativeToday = paceData[paceData.length - 1]?.cumulative ?? 0;

  const trendData = report.monthlyTrend.map((t) => ({
    label: `${MONTH_SHORT[t.month - 1]} ${String(t.year).slice(2)}`,
    income: Number(t.income ?? 0),
    spent: t.spent,
    allocated: t.allocated,
  }));
  const hasIncomeTrend = trendData.some((row) => row.income > 0);

  const ranked = [...spentRows].sort((a, b) => b.spent - a.spent);
  const memberTotal = report.byMember.reduce((sum, m) => sum + m.spent, 0);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Przychody" value={formatCurrency(income)} tone="positive" icon={ArrowUpRight} hint="Wpływy na konta w budżecie w tym miesiącu." />
        <StatCard
          label="Wydatki"
          value={formatCurrency(totalSpent)}
          tone="negative"
          icon={ArrowDownRight}
          hint={totalAllocated > 0 ? `Plan (koperty): ${formatCurrency(totalAllocated)} · realizacja ${formatPercent(percentOf(totalSpent, totalAllocated))}` : "Brak przydziałów w kopertach."}
        />
        <StatCard
          label="Saldo miesiąca"
          value={formatCurrency(net)}
          valueClassName={cn(net < 0 && "text-destructive")}
          tone={net >= 0 ? "info" : "negative"}
          icon={Wallet}
          hint="Przychody minus wydatki."
        />
        <StatCard
          label="Stopa oszczędności"
          value={income > 0 ? formatPercent(savingsRate) : "—"}
          tone="primary"
          icon={PiggyBank}
          hint={income > 0 ? "Część przychodu, która została." : "Pojawi się, gdy będzie przychód."}
          help="(Przychody − wydatki) ÷ przychody. Wpłaty do kopert oszczędnościowych liczą się jako wydatki, więc realna stopa może być wyższa."
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Struktura wydatków"
          badge={getMonthLabel(report.year, report.month)}
          help="Udział grup kopert w wydatkach miesiąca. Mniejsze grupy składają się w „Inne”."
          isEmpty={groupData.length === 0}
          empty="Brak wydatków w tym miesiącu."
          table={{
            columns: [
              { key: "name", label: "Grupa" },
              { key: "amount", label: "Kwota", align: "right" },
              { key: "pct", label: "Udział", align: "right" },
            ],
            rows: groups.map((g) => ({ name: g.name, amount: formatCurrency(g.size), pct: formatPercent(percentOf(g.size, totalSpent)) })),
          }}
        >
          <DonutChart data={groupData} centerLabel="wydatki" height={220} />
        </ChartCard>

        <ChartCard
          title="Plan vs wykonanie"
          description="Największe koperty: szary słupek to plan, zielony to wydatki."
          help="Szary słupek dłuższy niż zielony = zostało w kopercie. Zielony dłuższy = plan przekroczony."
          isEmpty={compareData.length === 0}
          empty="Przydziel pieniądze do kopert, żeby porównać plan z wykonaniem."
          table={{
            columns: [
              { key: "name", label: "Koperta" },
              { key: "plan", label: "Plan", align: "right" },
              { key: "actual", label: "Wydano", align: "right" },
              { key: "pct", label: "Realizacja", align: "right" },
            ],
            rows: compareData.map((c) => ({
              name: c.name,
              plan: formatCurrency(c.plan),
              actual: formatCurrency(c.actual),
              pct: c.plan > 0 ? formatPercent(percentOf(c.actual, c.plan)) : "—",
            })),
          }}
        >
          <PlanVsActualChart data={compareData} />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Tempo wydatków w miesiącu"
          description={
            totalAllocated > 0
              ? `Do ${lastDay}. dnia wydano ${formatCurrency(cumulativeToday)}; przy równym tempie byłoby ${formatCurrency(pacePlanToday)}.`
              : "Wydatki narastająco dzień po dniu."
          }
          help="Linia ciągła to suma wydatków od początku miesiąca. Linia przerywana to plan rozłożony równo na dni. Gdy ciągła jest nad przerywaną, wydajesz szybciej niż plan."
          isEmpty={paceData.length === 0 || (cumulativeToday <= 0 && totalAllocated <= 0)}
          empty="Brak wydatków w tym miesiącu."
          table={{
            columns: [
              { key: "day", label: "Dzień" },
              { key: "spent", label: "Wydano", align: "right" },
              { key: "cumulative", label: "Narastająco", align: "right" },
            ],
            rows: (report.daily ?? [])
              .slice(0, lastDay)
              .filter((row) => row.spent !== 0)
              .map((row) => ({ day: String(row.day), spent: formatCurrency(row.spent), cumulative: formatCurrency(row.cumulative) })),
          }}
        >
          <TrendChart
            data={paceData}
            height={230}
            labelFormatter={(label) => `${label}. dzień`}
            series={[
              { key: "cumulative", name: "Wydano narastająco", color: CHART_COLORS.expense, area: true },
              ...(totalAllocated > 0 ? [{ key: "plan", name: "Plan równym tempem", color: CHART_COLORS.plan, dashed: true }] : []),
            ]}
          />
        </ChartCard>

        <ChartCard
          title="Trend 6 miesięcy"
          description="Przychody, wydatki i plan w ostatnich miesiącach."
          help="Jeśli czerwona linia (wydatki) regularnie przecina zieloną (przychody), miesiące kończą się na minusie. Szara przerywana to suma przydziałów do kopert."
          isEmpty={trendData.every((row) => row.spent === 0 && row.income === 0 && row.allocated === 0)}
          table={{
            columns: [
              { key: "label", label: "Miesiąc" },
              { key: "income", label: "Przychody", align: "right" },
              { key: "spent", label: "Wydatki", align: "right" },
              { key: "allocated", label: "Plan", align: "right" },
            ],
            rows: trendData.map((row) => ({
              label: row.label,
              income: formatCurrency(row.income),
              spent: formatCurrency(row.spent),
              allocated: formatCurrency(row.allocated),
            })),
          }}
        >
          <TrendChart
            data={trendData}
            height={230}
            series={[
              ...(hasIncomeTrend ? [{ key: "income", name: "Przychody", color: CHART_COLORS.income }] : []),
              { key: "spent", name: "Wydatki", color: CHART_COLORS.expense, area: true },
              { key: "allocated", name: "Plan (koperty)", color: CHART_COLORS.plan, dashed: true },
            ]}
          />
        </ChartCard>
      </div>

      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
          <div>
            <CardTitle>Wydatki według kategorii</CardTitle>
            <CardDescription className="text-xs">Wszystkie koperty z wydatkami, od największej. Pasek pokazuje realizację planu.</CardDescription>
          </div>
          <Badge>{ranked.length} kopert</Badge>
        </CardHeader>
        <CardContent>
          {ranked.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Brak wydatków w tym miesiącu.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr className="border-b">
                    <th className="px-2 py-2 text-left font-semibold">Koperta</th>
                    <th className="px-2 py-2 text-right font-semibold">Wydano</th>
                    <th className="hidden px-2 py-2 text-right font-semibold sm:table-cell">Udział</th>
                    <th className="hidden px-2 py-2 text-right font-semibold md:table-cell">Plan</th>
                    <th className="w-[30%] px-2 py-2 text-right font-semibold">Realizacja</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map((c, index) => (
                    <tr key={c.categoryId} className="border-b border-border/60 last:border-b-0">
                      <td className="px-2 py-2">
                        <span className="flex items-center gap-2">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: seriesColor(Math.min(index, 7)) }} aria-hidden />
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{c.categoryName}</span>
                            <span className="block text-[11px] text-muted-foreground">{c.groupName}</span>
                          </span>
                        </span>
                      </td>
                      <td className="tnum px-2 py-2 text-right font-semibold">{formatCurrency(c.spent)}</td>
                      <td className="tnum hidden px-2 py-2 text-right text-muted-foreground sm:table-cell">{formatPercent(percentOf(c.spent, totalSpent))}</td>
                      <td className="tnum hidden px-2 py-2 text-right text-muted-foreground md:table-cell">{c.allocated > 0 ? formatCurrency(c.allocated) : "—"}</td>
                      <td className="px-2 py-2">
                        {c.allocated > 0 ? (
                          <RealizationBar percent={percentOf(c.spent, c.allocated)} size="sm" />
                        ) : (
                          <div className="flex justify-end">
                            <Badge variant="neutral">bez planu</Badge>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {report.byMember.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Wydatki według domowników</CardTitle>
            <CardDescription className="text-xs">Kto zapisał wydatki w tym miesiącu (według osoby dodającej).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {report.byMember.map((m, index) => {
              const pct = percentOf(m.spent, memberTotal);
              return (
                <div key={m.userId}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">{m.displayName}</span>
                    <span className="tnum font-semibold">
                      {formatCurrency(m.spent)} <span className="text-xs font-normal text-muted-foreground">· {formatPercent(pct)}</span>
                    </span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: seriesColor(index) }} />
                  </div>
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">
              Podział „kto za co zapłacił” i rozliczenia są w{" "}
              <Link href="/household" className="text-primary underline">
                Wspólnym budżecie
              </Link>
              .
            </p>
          </CardContent>
        </Card>
      )}

      <Explainer title="Skąd biorą się te liczby?">
        <p>
          <strong>Wydatki</strong> to ujemne ruchy z kont w budżecie przypisane do kopert (po podziale na kategorie, jeśli transakcja była dzielona).
          Transfery, salda otwarcia i korekty są pomijane. Zakupy kartą kredytową liczą się w dniu zakupu.
        </p>
        <p>
          <strong>Plan</strong> to suma przydziałów do kopert w tym miesiącu (Budżet miesiąca). <strong>Realizacja</strong> = wydano ÷ plan.
        </p>
        <p>Każdy wykres ma przełącznik na tabelę (ikona w rogu karty) — te same liczby bez kolorów, wygodne do druku i czytników ekranu.</p>
      </Explainer>
    </div>
  );
}
