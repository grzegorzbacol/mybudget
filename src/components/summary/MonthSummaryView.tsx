"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Info,
  Lightbulb,
  Minus,
  PiggyBank,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/StatCard";
import { BalanceBreakdownDialog } from "@/components/summary/BalanceBreakdownDialog";
import { Explainer } from "@/components/Explainer";
import { ChartCard, DonutChart, RealizationBar, formatPercent, percentOf, seriesColor } from "@/components/charts";
import { formatCurrency, formatDateShort, formatTransactionCount, getMonthLabel } from "@/lib/format";
import { MONTH_LONG } from "@/components/charts/chart-theme";
import { activityTransactionsHref, categoryTransactionsHref } from "@/lib/transaction-list";
import type { HighlightTone, MonthChange, MonthSummary } from "@/lib/month-summary";
import { cn } from "@/lib/utils";

interface MonthSummaryViewProps {
  summary: MonthSummary;
}

const HIGHLIGHT_STYLE: Record<HighlightTone, { icon: typeof Info; className: string }> = {
  positive: { icon: CheckCircle2, className: "bg-success/12 text-success" },
  negative: { icon: AlertTriangle, className: "bg-destructive/12 text-destructive" },
  warning: { icon: AlertTriangle, className: "bg-warning/14 text-warning" },
  info: { icon: Info, className: "bg-info/12 text-info" },
};

/**
 * Zmiana względem poprzedniego miesiąca: strzałka, kwota i procent.
 * `goodWhenUp` mówi, czy wzrost to dobra wiadomość (przychody) czy zła (wydatki).
 */
function ChangeBadge({ change, goodWhenUp, label }: { change: MonthChange; goodWhenUp: boolean; label?: string }) {
  const flat = Math.abs(change.amount) <= 0.004;
  const up = change.amount > 0;
  const good = flat ? null : up === goodWhenUp;
  const Icon = flat ? Minus : up ? TrendingUp : TrendingDown;
  return (
    <span
      className={cn(
        "tnum inline-flex items-center gap-1 text-xs font-medium",
        flat ? "text-muted-foreground" : good ? "text-success" : "text-destructive"
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {flat ? "bez zmian" : `${up ? "+" : "−"}${formatCurrency(Math.abs(change.amount))}`}
      {!flat && change.percent != null ? <span className="text-muted-foreground">({formatPercent(Math.abs(change.percent))})</span> : null}
      {label ? <span className="font-normal text-muted-foreground">{label}</span> : null}
    </span>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export function MonthSummaryView({ summary }: MonthSummaryViewProps) {
  const { totals, previousTotals, change, plan, days } = summary;
  const prevLabel = `vs ${MONTH_LONG[summary.previous.month - 1].toLowerCase()}`;
  const hasData = totals.income > 0.004 || totals.expense > 0.004;
  const spentCategories = summary.categories.filter((row) => row.amount > 0.004);
  const groupData = summary.groups.filter((row) => row.amount > 0.004).map((row) => ({ name: row.groupName, value: row.amount }));
  const incomeTotal = totals.income;
  const [balanceOpen, setBalanceOpen] = useState(false);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Przychody"
          value={formatCurrency(totals.income)}
          tone="positive"
          icon={ArrowUpRight}
          href={activityTransactionsHref("income", summary.year, summary.month)}
          hint={
            previousTotals.income > 0.004 || totals.income > 0.004 ? (
              <ChangeBadge change={change.income} goodWhenUp label={prevLabel} />
            ) : (
              "Brak przychodów w tym i poprzednim miesiącu."
            )
          }
          help="Wpływy na konta w budżecie: wynagrodzenie i inne przychody. Transfery między własnymi kontami i zwroty do kopert nie liczą się jako przychód. Kliknij kartę, żeby zobaczyć transakcje, które składają się na tę kwotę."
        />
        <StatCard
          label="Wydatki"
          value={formatCurrency(totals.expense)}
          tone="negative"
          icon={ArrowDownRight}
          href={activityTransactionsHref("expense", summary.year, summary.month)}
          hint={
            previousTotals.expense > 0.004 || totals.expense > 0.004 ? (
              <ChangeBadge change={change.expense} goodWhenUp={false} label={prevLabel} />
            ) : (
              "Brak wydatków w tym i poprzednim miesiącu."
            )
          }
          help="Faktyczne wydatki z kont w budżecie, razem z wpłatami do kopert oszczędnościowych. Zakupy kartą liczą się w dniu zakupu, spłata karty to transfer. Kliknij kartę, żeby zobaczyć transakcje, które składają się na tę kwotę."
        >
          <dl className="mt-2 space-y-1 border-t pt-2 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <dt>🏦 Z konta w banku</dt>
              <dd className="tnum shrink-0 text-base font-bold">{formatCurrency(totals.expenseBank)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt>💵 Gotówką</dt>
              <dd className="tnum shrink-0 text-base font-bold">{formatCurrency(totals.expenseCash)}</dd>
            </div>
          </dl>
        </StatCard>
        <StatCard
          label="Saldo miesiąca"
          value={formatCurrency(totals.net)}
          valueClassName={cn(totals.net < -0.004 && "text-destructive")}
          tone={totals.net >= -0.004 ? "info" : "negative"}
          icon={Wallet}
          onClick={() => setBalanceOpen(true)}
          hint={
            previousTotals.income > 0.004 || previousTotals.expense > 0.004 ? (
              <ChangeBadge change={change.net} goodWhenUp label={prevLabel} />
            ) : (
              "Przychody minus wydatki."
            )
          }
        >
          <p className="text-xs font-medium text-primary">Gotówka i konta →</p>
        </StatCard>
        <StatCard
          label="Stopa oszczędności"
          value={totals.savingsRate != null ? formatPercent(totals.savingsRate) : "—"}
          tone="primary"
          icon={PiggyBank}
          hint={
            plan.allocated > 0.004 && plan.realization != null
              ? `Plan kopert: ${formatCurrency(plan.allocated)} · realizacja ${formatPercent(plan.realization)}`
              : totals.savingsRate != null
                ? "Część przychodu, która została."
                : "Pojawi się, gdy będzie przychód."
          }
          help="(Przychody − wydatki) ÷ przychody. Wpłaty do kopert oszczędnościowych liczą się jako wydatki, więc realna stopa może być wyższa."
        />
      </div>
      <BalanceBreakdownDialog open={balanceOpen} onOpenChange={setBalanceOpen}
        monthNet={totals.net}
        monthLabel={getMonthLabel(summary.year, summary.month)}
        spentBank={totals.expenseBank}
        spentCash={totals.expenseCash}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Lightbulb className="h-4 w-4 text-warning" aria-hidden />
                W skrócie
              </CardTitle>
              <CardDescription className="text-xs">Najważniejsze wnioski z tego miesiąca, liczone automatycznie.</CardDescription>
            </div>
            <Badge className="capitalize">{getMonthLabel(summary.year, summary.month)}</Badge>
          </CardHeader>
          <CardContent>
            {summary.highlights.length === 0 ? (
              <EmptyNote>
                {hasData ? "Za mało danych na wnioski." : "W tym miesiącu nie ma jeszcze zaksięgowanych ruchów. Dodaj transakcje lub zaimportuj wyciąg z banku."}
              </EmptyNote>
            ) : (
              <ul className="space-y-2.5">
                {summary.highlights.map((item) => {
                  const style = HIGHLIGHT_STYLE[item.tone];
                  const Icon = style.icon;
                  const body = (
                    <>
                      <span className={cn("mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full", style.className)}>
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                      </span>
                      <span className="text-sm leading-relaxed">{item.text}</span>
                    </>
                  );
                  return (
                    <li key={item.id}>
                      {item.href ? (
                        <Link
                          href={item.href}
                          className="-mx-2 flex items-start gap-3 rounded-md px-2 py-1 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                        >
                          {body}
                        </Link>
                      ) : (
                        <div className="flex items-start gap-3 py-1">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
              Rytm miesiąca
            </CardTitle>
            <CardDescription className="text-xs">
              {days.elapsed === 0
                ? "Miesiąc jeszcze się nie zaczął."
                : days.elapsed < days.inMonth
                  ? `Minęło ${days.elapsed} z ${days.inMonth} dni.`
                  : "Miesiąc zamknięty."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Średnio na dzień</dt>
                <dd className="tnum font-semibold">{days.elapsed > 0 ? formatCurrency(days.averagePerDay) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Dni z wydatkiem</dt>
                <dd className="tnum font-semibold">
                  {days.withSpending}
                  {days.elapsed > 0 ? <span className="text-xs font-normal text-muted-foreground"> / {days.elapsed}</span> : null}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Na dzień z wydatkiem</dt>
                <dd className="tnum font-semibold">{days.withSpending > 0 ? formatCurrency(days.averagePerSpendingDay) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Najdroższy dzień</dt>
                <dd className="tnum font-semibold">
                  {days.peak ? (
                    <>
                      {formatCurrency(days.peak.amount)}
                      <span className="text-xs font-normal text-muted-foreground"> · {days.peak.day}.</span>
                    </>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Wydatki</dt>
                <dd className="font-semibold">{formatTransactionCount(totals.expenseCount)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Przychody</dt>
                <dd className="font-semibold">{formatTransactionCount(totals.incomeCount)}</dd>
              </div>
            </dl>
            {plan.allocated > 0.004 && plan.realization != null ? (
              <div className="mt-4 border-t pt-3">
                <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                  <span>Realizacja planu kopert</span>
                  <span className="tnum">{formatPercent(plan.realization)}</span>
                </div>
                <RealizationBar percent={plan.realization} />
                <p className="tnum mt-1 text-[11px] text-muted-foreground">
                  {plan.remaining >= 0 ? `Zostało ${formatCurrency(plan.remaining)} z planu.` : `Plan przekroczony o ${formatCurrency(Math.abs(plan.remaining))}.`}
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
            <div>
              <CardTitle>Kategorie wydatków</CardTitle>
              <CardDescription className="text-xs">Od największej. Kliknij wiersz, żeby zobaczyć transakcje tej kategorii.</CardDescription>
            </div>
            <Badge variant="neutral">{spentCategories.length} kategorii</Badge>
          </CardHeader>
          <CardContent>
            {spentCategories.length === 0 ? (
              <EmptyNote>Brak wydatków w tym miesiącu.</EmptyNote>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-2 py-2 text-left font-semibold">Kategoria</th>
                      <th className="px-2 py-2 text-right font-semibold">Wydano</th>
                      <th className="hidden w-[26%] px-2 py-2 text-left font-semibold sm:table-cell">Udział</th>
                      <th className="hidden px-2 py-2 text-right font-semibold md:table-cell">{prevLabel}</th>
                      <th className="hidden px-2 py-2 text-right font-semibold lg:table-cell">Plan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {spentCategories.map((row, index) => (
                      <tr key={row.id ?? "uncategorized"} className="group border-b border-border/60 last:border-b-0">
                        <td className="px-2 py-2">
                          <Link
                            href={categoryTransactionsHref(row.id, summary.year, summary.month)}
                            className="flex items-center gap-2 rounded-md hover:underline focus-visible:outline-none focus-visible:underline"
                            title="Pokaż transakcje z tej kategorii"
                          >
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: seriesColor(Math.min(index, 7)) }} aria-hidden />
                            <span className="min-w-0">
                              <span className={cn("block truncate font-medium", !row.id && "text-warning")}>
                                {row.icon ? `${row.icon} ` : ""}
                                {row.name}
                              </span>
                              <span className="block text-[11px] text-muted-foreground">
                                {row.groupName} · {formatTransactionCount(row.count)}
                              </span>
                            </span>
                          </Link>
                        </td>
                        <td className="tnum px-2 py-2 text-right font-semibold">{formatCurrency(row.amount)}</td>
                        <td className="hidden px-2 py-2 sm:table-cell">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                              <div className="h-full rounded-full" style={{ width: `${Math.min(100, row.share)}%`, background: seriesColor(Math.min(index, 7)) }} />
                            </div>
                            <span className="tnum w-10 text-right text-[11px] text-muted-foreground">{formatPercent(row.share)}</span>
                          </div>
                        </td>
                        <td className="hidden px-2 py-2 text-right md:table-cell">
                          {row.previousAmount > 0.004 ? (
                            <ChangeBadge change={row.change} goodWhenUp={false} />
                          ) : (
                            <span className="text-xs text-muted-foreground">nowa</span>
                          )}
                        </td>
                        <td className="tnum hidden px-2 py-2 text-right text-muted-foreground lg:table-cell">
                          {row.allocated > 0.004 ? (
                            <span className={cn(row.amount > row.allocated + 0.004 && "font-medium text-destructive")}>
                              {formatCurrency(row.allocated)}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t">
                      <td className="px-2 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Razem</td>
                      <td className="tnum px-2 py-2 text-right font-bold">{formatCurrency(totals.expense)}</td>
                      <td className="hidden px-2 py-2 sm:table-cell" />
                      <td className="hidden px-2 py-2 text-right md:table-cell">
                        {previousTotals.expense > 0.004 ? <ChangeBadge change={change.expense} goodWhenUp={false} /> : null}
                      </td>
                      <td className="tnum hidden px-2 py-2 text-right text-muted-foreground lg:table-cell">
                        {plan.allocated > 0.004 ? formatCurrency(plan.allocated) : "—"}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <ChartCard
          className="lg:col-span-2"
          title="Struktura wydatków"
          badge={getMonthLabel(summary.year, summary.month)}
          help="Udział grup kopert w wydatkach miesiąca. Mniejsze grupy składają się w „Inne”."
          isEmpty={groupData.length === 0}
          empty="Brak wydatków w tym miesiącu."
          table={{
            columns: [
              { key: "name", label: "Grupa" },
              { key: "amount", label: "Kwota", align: "right" },
              { key: "pct", label: "Udział", align: "right" },
              { key: "prev", label: prevLabel, align: "right" },
            ],
            rows: summary.groups
              .filter((row) => row.amount > 0.004)
              .map((row) => ({
                name: row.groupName,
                amount: formatCurrency(row.amount),
                pct: formatPercent(row.share),
                prev: row.previousAmount > 0.004 ? <ChangeBadge change={row.change} goodWhenUp={false} /> : "nowa",
              })),
          }}
        >
          <DonutChart data={groupData} centerLabel="wydatki" legend="below" height={200} />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Źródła przychodów</CardTitle>
            <CardDescription className="text-xs">Skąd przyszły pieniądze w tym miesiącu.</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.incomeSources.length === 0 ? (
              <EmptyNote>Brak przychodów w tym miesiącu.</EmptyNote>
            ) : (
              <ul className="space-y-2.5">
                {summary.incomeSources.map((row, index) => (
                  <li key={row.id ?? row.name}>
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: seriesColor(index) }} aria-hidden />
                        <span className="truncate">
                          {row.icon ? `${row.icon} ` : ""}
                          {row.name}
                        </span>
                      </span>
                      <span className="tnum shrink-0 font-semibold text-success">{formatCurrency(row.amount)}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-success" style={{ width: `${Math.min(100, percentOf(row.amount, incomeTotal))}%` }} />
                      </div>
                      <span className="tnum w-10 text-right text-[11px] text-muted-foreground">{formatPercent(row.share)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Największe wydatki</CardTitle>
            <CardDescription className="text-xs">Pojedyncze transakcje z najwyższą kwotą.</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.largestExpenses.length === 0 ? (
              <EmptyNote>Brak wydatków w tym miesiącu.</EmptyNote>
            ) : (
              <ol className="space-y-2">
                {summary.largestExpenses.map((row, index) => (
                  <li key={row.id ?? `${row.date}-${index}`} className="flex items-center gap-3 text-sm">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{row.payee}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {formatDateShort(row.date)} · {row.categoryIcon ? `${row.categoryIcon} ` : ""}
                        {row.categoryName}
                      </span>
                    </span>
                    <span className="tnum shrink-0 font-semibold">{formatCurrency(row.amount)}</span>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Gdzie najczęściej</CardTitle>
            <CardDescription className="text-xs">Odbiorcy z największą sumą wydatków w miesiącu.</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.topPayees.length === 0 ? (
              <EmptyNote>Brak danych.</EmptyNote>
            ) : (
              <ol className="space-y-2">
                {summary.topPayees.map((row, index) => (
                  <li key={row.name} className="flex items-center gap-3 text-sm">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{row.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatTransactionCount(row.count)} · {formatPercent(row.share)} wydatków
                      </span>
                    </span>
                    <span className="tnum shrink-0 font-semibold">{formatCurrency(row.amount)}</span>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>

      {summary.overspent.length > 0 ? (
        <Card className="border-destructive/40">
          <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
                Koperty ponad plan
              </CardTitle>
              <CardDescription className="text-xs">Wydano więcej, niż przydzielono w Budżecie miesiąca.</CardDescription>
            </div>
            <Badge variant="destructive">
              łącznie {formatCurrency(summary.overspent.reduce((sum, row) => sum + row.over, 0))}
            </Badge>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2.5">
              {summary.overspent.map((row) => (
                <li key={row.id} className="grid grid-cols-[1fr_auto] items-center gap-3 text-sm sm:grid-cols-[12rem_1fr_auto]">
                  <Link href={categoryTransactionsHref(row.id, summary.year, summary.month)} className="truncate font-medium hover:underline">
                    {row.icon ? `${row.icon} ` : ""}
                    {row.name}
                  </Link>
                  <div className="col-span-2 sm:col-span-1">
                    <RealizationBar percent={percentOf(row.spent, row.allocated)} size="sm" />
                    <p className="tnum mt-0.5 text-[11px] text-muted-foreground">
                      {formatCurrency(row.spent)} z {formatCurrency(row.allocated)}
                    </p>
                  </div>
                  <span className="tnum hidden shrink-0 font-semibold text-destructive sm:inline">+{formatCurrency(row.over)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              Przesuń pieniądze między kopertami w{" "}
              <Link href="/budget" className="text-primary underline">
                Budżecie miesiąca
              </Link>
              , żeby pokryć przekroczenia.
            </p>
          </CardContent>
        </Card>
      ) : null}

      <Explainer title="Jak liczone są te kwoty?">
        <p>
          <strong>Przychody</strong> to wpływy na konta w budżecie (np. wynagrodzenie). Transfery między własnymi kontami, salda otwarcia i
          korekty nie są przychodem ani wydatkiem.
        </p>
        <p>
          <strong>Wydatki</strong> to ruchy ujemne z kont w budżecie przypisane do kopert (po podziale, jeśli transakcja była dzielona), razem z
          wpłatami do kopert oszczędnościowych. Zakupy kartą kredytową liczą się w dniu zakupu; spłata karty to transfer.
        </p>
        <p>
          <strong>Porównanie</strong> odnosi się do poprzedniego miesiąca kalendarzowego. Kategoria oznaczona „nowa” nie miała wydatków w
          poprzednim miesiącu. <strong>Plan</strong> to suma przydziałów do kopert w tym miesiącu.
        </p>
      </Explainer>
    </div>
  );
}
