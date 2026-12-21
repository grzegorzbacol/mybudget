"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, PiggyBank, Plus, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { MoneySplit } from "@/components/summary/MoneySplit";
import { Explainer } from "@/components/Explainer";
import { MiniCalendar, type CalendarDayMark } from "@/components/MiniCalendar";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { PlanForm } from "@/components/plan/PlanForm";
import { SectionErrorBoundary } from "@/components/SectionErrorBoundary";
import {
  ChartCard,
  DonutChart,
  MonthlyFlowChart,
  RealizationBar,
  MONTH_LONG,
  MONTH_SHORT,
  formatPercent,
  percentOf,
  seriesColor,
} from "@/components/charts";
import { useYearlyReport } from "@/hooks/use-reports";
import { usePaymentsBoard } from "@/hooks/use-payments";
import { formatCurrency, getCurrentYearMonth } from "@/lib/format";
import { categoryTransactionsHref } from "@/lib/transaction-list";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

export default function OverviewPage() {
  const current = getCurrentYearMonth();
  const [year, setYear] = useState(current.year);
  const [month, setMonth] = useState(current.month);
  const [formOpen, setFormOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const router = useRouter();

  const { data: report, isPending, isError, error, refetch, isFetching } = useYearlyReport(year);
  const { data: payments } = usePaymentsBoard(year, month);

  const months = report?.months ?? [];
  const flow = months.map((row) => ({
    label: MONTH_SHORT[row.month - 1],
    income: row.income,
    expense: row.expense,
  }));
  const monthRow = months[month - 1];
  const monthCategories = report?.expenseByMonthCategory?.[month] ?? [];
  const monthExpense = monthCategories.reduce((sum, row) => sum + row.amount, 0);

  const calendarMarks = useMemo(() => {
    const marks: Record<number, CalendarDayMark> = {};
    for (const day of report?.spendingDaysByMonth?.[month] ?? []) marks[day] = { ...marks[day], spent: true };
    for (const item of payments?.items ?? []) {
      const day = Number(item.dueDate.slice(8, 10));
      if (!Number.isInteger(day)) continue;
      marks[day] = { ...marks[day], due: true, overdue: marks[day]?.overdue || item.status === "overdue" };
    }
    return marks;
  }, [report, payments, month]);

  const changeMonth = (y: number, m: number) => {
    setYear(y);
    setMonth(m);
  };

  const tableRows = months.map((row) => {
    const realization = row.allocated > 0 ? percentOf(row.expense, row.allocated) : NaN;
    return {
      month: MONTH_LONG[row.month - 1],
      income: formatCurrency(row.income),
      expense: formatCurrency(row.expense),
      net: (
        <span className={cn("font-semibold", row.net < 0 ? "text-destructive" : row.net > 0 ? "text-success" : "")}>
          {formatCurrency(row.net)}
        </span>
      ),
      allocated: row.allocated > 0 ? formatCurrency(row.allocated) : "—",
      realization: Number.isFinite(realization) ? formatPercent(realization) : "—",
    };
  });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={BRAND.eyebrow}
        title={
          <span className="inline-flex items-center gap-1">
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setYear((y) => y - 1)} aria-label="Poprzedni rok">
              <ChevronLeft className="h-5 w-5" />
            </Button>
            <span className="tnum">{year}</span>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setYear((y) => y + 1)} aria-label="Następny rok">
              <ChevronRight className="h-5 w-5" />
            </Button>
          </span>
        }
        description="Roczny przegląd budżetu i wydatków: co wpłynęło, co wyszło i ile zostało."
        actions={
          <Button onClick={() => setFormOpen(true)}>
            <Plus className="h-4 w-4" />
            Dodaj transakcję
          </Button>
        }
      />

      {isError && !report ? (
        <Card>
          <CardContent className="py-8 text-center text-sm">
            <p className="font-medium">Nie udało się wczytać podsumowania roku</p>
            <p className="mt-1 text-muted-foreground">{error instanceof Error ? error.message : "Spróbuj ponownie."}</p>
            <Button className="mt-4" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
              {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {isPending && !report ? <OverviewSkeleton /> : null}

      {report ? (
        <div className={cn("space-y-5 transition-opacity", isFetching && "opacity-70")}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Przychody roczne"
              value={formatCurrency(report.totals.income)}
              hint="Łącznie od stycznia do grudnia, konta w budżecie."
              tone="positive"
              icon={ArrowUpRight}
              help="Wpływy na konta w budżecie, które zasilają „Do rozdzielenia”: wynagrodzenie, inne przychody. Transfery między własnymi kontami i zwroty do kopert nie są przychodem."
            >
              <MoneySplit bankLabel="Na konto w banku" bank={report.totals.incomeBank} cash={report.totals.incomeCash} />
            </StatCard>
            <StatCard
              label="Wydatki roczne łącznie"
              value={formatCurrency(report.totals.expense)}
              hint={
                report.totals.activeMonths > 0
                  ? `Średnio ${formatCurrency(report.totals.avgMonthlyExpense)} miesięcznie (${report.totals.activeMonths} mies. z danymi).`
                  : "Jeszcze nic nie zaksięgowano."
              }
              tone="negative"
              icon={ArrowDownRight}
              help="Suma wydatków z kont w budżecie, łącznie z kopertami oszczędnościowymi. Zakupy kartą kredytową liczą się w dniu zakupu, a spłata karty już nie."
            >
              <MoneySplit bankLabel="Z konta w banku" bank={report.totals.expenseBank} cash={report.totals.expenseCash} />
            </StatCard>
            <StatCard
              label="Saldo roczne"
              value={formatCurrency(report.totals.net)}
              hint="Przychody minus wydatki łącznie."
              tone={report.totals.net >= 0 ? "info" : "negative"}
              icon={Wallet}
              valueClassName={report.totals.net < 0 ? "text-destructive" : undefined}
              help="Dodatnie saldo oznacza, że w tym roku zostało więcej, niż wydano. To nie jest saldo kont, tylko różnica ruchów w roku."
            >
              <MoneySplit
                bankLabel="Bank"
                cashLabel="Gotówka"
                bank={report.totals.incomeBank - report.totals.expenseBank}
                cash={report.totals.incomeCash - report.totals.expenseCash}
              />
            </StatCard>
            <StatCard
              label="Stopa oszczędności"
              value={formatPercent(report.totals.savingsRate)}
              hint="Jaka część przychodu została, licząc cały rok."
              tone="primary"
              icon={PiggyBank}
              help="(Przychody − wydatki) ÷ przychody. 20 % i więcej to dobry wynik dla gospodarstwa domowego."
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle>Kalendarz</CardTitle>
                <Badge variant="default" className="tnum">
                  Dzisiaj {current.month === month && current.year === year ? "·" : ""} {new Date().getDate()}.{String(current.month).padStart(2, "0")}
                </Badge>
              </CardHeader>
              <CardContent>
                <MiniCalendar
                  year={year}
                  month={month}
                  onChange={changeMonth}
                  marks={calendarMarks}
                  onSelectDay={() => router.push(`/transactions?year=${year}&month=${month}`)}
                />
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  Wybierz miesiąc strzałkami — wykres kategorii i zestawienie poniżej pokażą jego dane. Kliknięcie dnia otwiera rejestr tego miesiąca.
                </p>
              </CardContent>
            </Card>

            <ChartCard
              title="Struktura przychodów"
              badge={year}
              help="Skąd pochodzą pieniądze w tym roku. Procent liczony od sumy przychodów."
              isEmpty={report.incomeByCategory.length === 0}
              empty="Brak przychodów w tym roku. Dodaj wpływ wynagrodzenia w Transakcjach."
              table={{
                columns: [
                  { key: "name", label: "Źródło" },
                  { key: "amount", label: "Kwota", align: "right" },
                  { key: "pct", label: "Udział", align: "right" },
                ],
                rows: report.incomeByCategory.map((row) => ({
                  name: row.name,
                  amount: formatCurrency(row.amount),
                  pct: formatPercent(percentOf(row.amount, report.totals.income)),
                })),
              }}
            >
              <DonutChart
                data={report.incomeByCategory.map((row) => ({ id: row.id ?? undefined, name: row.name, value: row.amount }))}
                centerLabel="przychody"
                legend="below"
                height={190}
              />
            </ChartCard>

            <ChartCard
              title="Struktura wydatków"
              badge={year}
              help="Wydatki według grup kopert (np. Mieszkanie, Jedzenie). Mniejsze grupy składają się do pozycji „Inne”."
              isEmpty={report.expenseByGroup.length === 0}
              empty="Brak wydatków w tym roku."
              table={{
                columns: [
                  { key: "name", label: "Grupa" },
                  { key: "amount", label: "Kwota", align: "right" },
                  { key: "pct", label: "Udział", align: "right" },
                ],
                rows: report.expenseByGroup.map((row) => ({
                  name: row.groupName,
                  amount: formatCurrency(row.amount),
                  pct: formatPercent(percentOf(row.amount, report.totals.expense)),
                })),
              }}
            >
              <DonutChart
                data={report.expenseByGroup.map((row) => ({ name: row.groupName, value: row.amount }))}
                centerLabel="wydatki"
                legend="below"
                height={190}
              />
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-5">
            <ChartCard
              className="lg:col-span-3"
              title="Zestawienie miesięczne"
              badge={year}
              description="Przychody i wydatki miesiąc po miesiącu. Kliknij słupek, żeby wybrać miesiąc."
              help="Zielone słupki to przychody, czerwone to wydatki. W widoku tabeli zobaczysz też saldo miesiąca i realizację planu (wydatki ÷ przydzielone do kopert)."
              isEmpty={report.totals.activeMonths === 0}
              empty="W tym roku nie ma jeszcze zaksięgowanych ruchów."
              table={{
                columns: [
                  { key: "month", label: "Miesiąc" },
                  { key: "income", label: "Przychody", align: "right" },
                  { key: "expense", label: "Wydatki", align: "right" },
                  { key: "net", label: "Saldo", align: "right" },
                  { key: "allocated", label: "Plan (koperty)", align: "right" },
                  { key: "realization", label: "Realizacja", align: "right" },
                ],
                rows: tableRows,
              }}
            >
              <MonthlyFlowChart data={flow} onSelect={(index) => setMonth(index + 1)} />
              {monthRow ? (
                <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3 text-xs">
                  <div>
                    <p className="text-muted-foreground">{MONTH_LONG[month - 1]} · przychody</p>
                    <p className="tnum text-sm font-semibold text-success">{formatCurrency(monthRow.income)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">wydatki</p>
                    <p className="tnum text-sm font-semibold text-destructive">{formatCurrency(monthRow.expense)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">saldo</p>
                    <p className={cn("tnum text-sm font-semibold", monthRow.net < 0 ? "text-destructive" : "text-success")}>
                      {formatCurrency(monthRow.net)}
                    </p>
                  </div>
                </div>
              ) : null}
            </ChartCard>

            <Card className="lg:col-span-2">
              <CardHeader className="flex-row items-start justify-between space-y-0 pb-3">
                <div>
                  <CardTitle>Wydatki według kategorii</CardTitle>
                  <CardDescription className="text-xs">Udział w wydatkach wybranego miesiąca.</CardDescription>
                </div>
                <Badge>{MONTH_LONG[month - 1]}</Badge>
              </CardHeader>
              <CardContent>
                {monthCategories.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                    Brak wydatków w tym miesiącu.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {monthCategories.slice(0, 8).map((row, index) => {
                      const pct = percentOf(row.amount, monthExpense);
                      return (
                        <li key={row.id ?? row.name}>
                          <Link
                            href={categoryTransactionsHref(row.id, year, month)}
                            className="-mx-2 block rounded-md px-2 py-1 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                            title="Pokaż transakcje z tej kategorii"
                          >
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: seriesColor(index) }} aria-hidden />
                              <span className="truncate">
                                {row.icon ? `${row.icon} ` : ""}
                                {row.name}
                              </span>
                            </span>
                            <span className="tnum shrink-0 font-semibold">{formatCurrency(row.amount)}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: seriesColor(index) }} />
                            </div>
                            <span className="tnum w-10 text-right text-[11px] text-muted-foreground">{formatPercent(pct)}</span>
                          </div>
                          </Link>
                        </li>
                      );
                    })}
                    {monthCategories.length > 8 ? (
                      <li className="text-xs text-muted-foreground">
                        … i {monthCategories.length - 8} więcej. Pełna lista w{" "}
                        <Link href="/reports" className="text-primary underline">
                          Raportach
                        </Link>
                        .
                      </li>
                    ) : null}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle>Plan vs wykonanie w miesiącach</CardTitle>
                <CardDescription className="text-xs">
                  Ile z kwot przydzielonych do kopert faktycznie wydano. Miesiące bez przydziałów są pominięte.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {months.some((row) => row.allocated > 0) ? (
                  <ul className="space-y-2.5">
                    {months
                      .filter((row) => row.allocated > 0)
                      .map((row) => (
                        <li key={row.month} className="grid grid-cols-[5.5rem_1fr] items-center gap-3 text-sm">
                          <span className="font-medium">{MONTH_LONG[row.month - 1]}</span>
                          <div>
                            <RealizationBar percent={percentOf(row.expense, row.allocated)} />
                            <p className="tnum mt-0.5 text-[11px] text-muted-foreground">
                              {formatCurrency(row.expense)} z {formatCurrency(row.allocated)}
                            </p>
                          </div>
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                    Przydziel pieniądze do kopert w{" "}
                    <Link href="/budget" className="text-primary underline">
                      Budżecie miesiąca
                    </Link>
                    , a tu pojawi się realizacja planu.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle>Gdzie najwięcej wydajesz</CardTitle>
                <CardDescription className="text-xs">Odbiorcy z największą sumą wydatków w roku.</CardDescription>
              </CardHeader>
              <CardContent>
                {report.topPayees.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Brak danych.</p>
                ) : (
                  <ol className="space-y-2">
                    {report.topPayees.map((row, index) => (
                      <li key={row.name} className="flex items-center gap-3 text-sm">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{row.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {row.count} {row.count === 1 ? "transakcja" : row.count < 5 ? "transakcje" : "transakcji"} ·{" "}
                            {formatPercent(percentOf(row.amount, report.totals.expense))} wydatków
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

          <Explainer title="Jak liczone są te kwoty?">
            <p>
              <strong>Przychody</strong> to wpływy na konta w budżecie (np. wynagrodzenie). Transfery między własnymi kontami,
              salda otwarcia i korekty nie są przychodem ani wydatkiem.
            </p>
            <p>
              <strong>Wydatki</strong> to ruchy ujemne z kont w budżecie przypisane do kopert, w tym wpłaty do kopert
              oszczędnościowych. Zakupy kartą kredytową liczą się w dniu zakupu; spłata karty to transfer.
            </p>
            <p>
              <strong>Plan</strong> to suma kwot przydzielonych do kopert w danym miesiącu (Budżet miesiąca). Realizacja = wydatki ÷ plan.
              Zielony pasek: poniżej 85 %, bursztynowy: blisko limitu, czerwony: przekroczony.
            </p>
          </Explainer>
        </div>
      ) : null}

      <SectionErrorBoundary>
        <TransactionForm open={formOpen} onOpenChange={setFormOpen} onPlanInstead={() => setPlanOpen(true)} />
        <PlanForm open={planOpen} onOpenChange={setPlanOpen} />
      </SectionErrorBoundary>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-busy="true" aria-live="polite">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="h-72 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
      <p className="text-center text-sm text-muted-foreground">Liczę cały rok…</p>
    </div>
  );
}
