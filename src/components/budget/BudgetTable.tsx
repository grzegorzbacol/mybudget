"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDownRight, ChevronDown, ChevronLeft, ChevronRight, Copy, Landmark, PiggyBank, Plus, TrendingUp, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CategoryEmojiPicker } from "@/components/envelopes/CategoryEmojiPicker";
import { CategoryIcon } from "@/components/envelopes/CategoryIcon";
import { EnvelopeGroupPicker } from "@/components/envelopes/EnvelopeGroupPicker";
import { StatCard } from "@/components/StatCard";
import { HelpTip } from "@/components/HelpTip";
import { Explainer } from "@/components/Explainer";
import { RealizationBar } from "@/components/charts/RealizationBar";
import { percentOf } from "@/components/charts/chart-theme";
import { useAllocateMany, useBudget } from "@/hooks/use-budget";
import { formatCurrency, formatTransactionCount, getMonthLabel } from "@/lib/format";
import {
  checkBudgetMonthAccounts,
  CREDIT_PAYMENT_GROUP,
  envelopeRowsFromBudget,
  planFillEnvelopeGaps,
  readyToAssignWarning,
} from "@/lib/budget";
import { creditCardFundingBanner, creditCardOverspendNote, creditCardRowStatus } from "@/lib/credit-cards";
import { AccountsBudgetCheckBanner } from "./AccountsBudgetCheck";
import { DEFAULT_CATEGORY_ICON, uniqueGroupNames } from "@/lib/categories";
import { cn } from "@/lib/utils";
import { CategoryPanel } from "./CategoryPanel";
import { AssignedInput, Money } from "./AssignedInput";
import type { BudgetCategoryRow } from "@/lib/types";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { uncategorizedQueueHref } from "@/lib/transaction-list";

interface BudgetTableProps {
  year: number;
  month: number;
  onMonthChange: (year: number, month: number) => void;
}

/** Wydatki w kopercie są ujemne; do paska realizacji potrzebna jest kwota dodatnia. */
function spentOf(activity: number): number {
  return Math.max(0, -Number(activity) || 0);
}

export function BudgetTable({ year, month, onMonthChange }: BudgetTableProps) {
  const { data, isError, error, refetch, isFetching } = useBudget(year, month);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? 12 : month - 1;
  const { data: previousData } = useBudget(previousYear, previousMonth);
  const [selected, setSelected] = useState<BudgetCategoryRow | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [draftGroups, setDraftGroups] = useState<string[]>([]);
  const [catName, setCatName] = useState("");
  const [catIcon, setCatIcon] = useState(DEFAULT_CATEGORY_ICON);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const revealPaymentCategory = (categoryId: string) => {
    setCollapsed((prev) => {
      if (!prev.has(CREDIT_PAYMENT_GROUP)) return prev;
      const next = new Set(prev);
      next.delete(CREDIT_PAYMENT_GROUP);
      return next;
    });
    window.setTimeout(() => {
      const row = document.getElementById(`budget-category-${categoryId}`);
      row?.scrollIntoView({ behavior: "smooth", block: "center" });
      const input = row?.querySelector("input");
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
    }, 50);
  };
  const allocateMany = useAllocateMany();
  const queryClient = useQueryClient();

  const goMonth = (delta: number) => {
    let m = month + delta;
    let y = year;
    if (m > 12) {
      m = 1;
      y += 1;
    } else if (m < 1) {
      m = 12;
      y -= 1;
    }
    onMonthChange(y, m);
  };

  const monthMatches = Boolean(data && data.year === year && data.month === month);

  if (!monthMatches && !isError) {
    return <BudgetSkeleton />;
  }

  if (!monthMatches && isError) {
    return (
      <div className="rounded-xl border border-warning/40 bg-card p-6 text-center">
        <p className="font-medium">Nie udało się wczytać budżetu</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {error instanceof Error ? error.message : "Sprawdź połączenie i spróbuj ponownie."}
        </p>
        <Button className="mt-4" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
          {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
        </Button>
      </div>
    );
  }

  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const allRows = envelopeRowsFromBudget(data);
  const previousMatches = previousData?.year === previousYear && previousData?.month === previousMonth;
  const previousRows = envelopeRowsFromBudget(previousMatches ? previousData : undefined);
  const previousActivityByCategory = new Map(previousRows.map((row) => [row.category.id, spentOf(row.activity)]));
  const previousAssignedByCategory = new Map(previousRows.map((row) => [row.category.id, Number(row.assigned) || 0]));
  const groupOptions = uniqueGroupNames([
    ...groups.map((group) => ({ group_name: group.groupName })),
    ...allRows.map((row) => row.category),
    ...draftGroups.map((group_name) => ({ group_name })),
  ]);
  const selectedGroup = groupName || groupOptions[0] || "";
  const readyToAssign = Number(data?.readyToAssign) || 0;
  const rtaPositive = readyToAssign >= 0;
  const rtaWarning = readyToAssignWarning({
    readyToAssign,
    assignedThisMonth: data?.totalAllocated ?? 0,
  });
  const accountsBudgetCheck = data && data.onBudgetCash != null ? checkBudgetMonthAccounts(data) : null;
  const gapPlan = planFillEnvelopeGaps(allRows, readyToAssign);
  const gapTotal = gapPlan.reduce((sum, row) => sum + row.add, 0);
  const selectedRow = selected ? allRows.find((row) => row.category.id === selected.category.id) ?? selected : null;

  const totalAllocated = Number(data?.totalAllocated) || 0;
  const totalSpent = spentOf(data?.totalActivity ?? 0);
  const difference = totalAllocated - totalSpent;
  const realization = totalAllocated > 0 ? percentOf(totalSpent, totalAllocated) : NaN;

  const copyPlan = allRows
    .filter((row) => (previousAssignedByCategory.get(row.category.id) ?? 0) > 0)
    .map((row) => ({ category_id: row.category.id, year, month, allocated: previousAssignedByCategory.get(row.category.id) ?? 0 }));
  const copyTotal = copyPlan.reduce((sum, row) => sum + row.allocated, 0);
  const planEmpty = totalAllocated === 0;

  const uncategorized = data?.uncategorizedCount ?? 0;
  const unfundedCards = (data?.creditCards ?? []).filter((card) => card.unfunded > 0.004);
  const hasAlerts =
    Boolean(rtaWarning) ||
    (accountsBudgetCheck && !accountsBudgetCheck.matches && !isFetching) ||
    unfundedCards.length > 0 ||
    uncategorized > 0 ||
    isError;

  return (
    <div className="space-y-5">
      {/* Pasek miesiąca */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center rounded-full border bg-card shadow-card">
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" onClick={() => goMonth(-1)} aria-label="Poprzedni miesiąc">
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <h2 className="min-w-[11rem] text-center text-base font-semibold capitalize">
            {getMonthLabel(year, month)}
            {isFetching && data ? <span className="ml-2 text-xs font-normal normal-case text-muted-foreground">odświeżanie…</span> : null}
          </h2>
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" onClick={() => goMonth(1)} aria-label="Następny miesiąc">
            <ChevronRight className="h-5 w-5" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="default">Plan vs wykonanie</Badge>
          {copyPlan.length > 0 && planEmpty ? (
            <Button
              size="sm"
              variant="outline"
              disabled={allocateMany.isPending}
              onClick={() => allocateMany.mutate(copyPlan)}
              title={`Przydziel tyle samo, co w ${getMonthLabel(previousYear, previousMonth)} (${formatCurrency(copyTotal)})`}
            >
              <Copy className="h-4 w-4" />
              Kopiuj plan z poprzedniego miesiąca
            </Button>
          ) : null}
        </div>
      </div>

      {/* KPI miesiąca */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Do rozdzielenia"
          value={formatCurrency(readyToAssign)}
          valueClassName={cn(!rtaPositive && "text-destructive")}
          tone={rtaPositive ? (readyToAssign > 0.004 ? "primary" : "positive") : "negative"}
          icon={Wallet}
          helpTitle="Do rozdzielenia"
          help="Gotówka na kontach w budżecie, której jeszcze nie przypisałeś do żadnej koperty. Cel: 0 zł — każda złotówka ma zadanie. Minus oznacza, że przydzieliłeś więcej, niż masz."
          hint={
            readyToAssign > 0.004
              ? "Przydziel tę kwotę do kopert, aż zostanie 0 zł."
              : rtaPositive
                ? "Każda złotówka ma zadanie."
                : "Przydzielono więcej, niż jest na kontach — zmniejsz przydziały."
          }
        >
          {gapPlan.length > 0 && readyToAssign > 0 ? (
            <Button
              className="mt-2 w-fit"
              size="sm"
              variant="outline"
              disabled={allocateMany.isPending}
              onClick={() =>
                allocateMany.mutate(
                  gapPlan.map((row) => ({ category_id: row.category_id, year, month, allocated: row.allocated }))
                )
              }
            >
              Zasil braki ({formatCurrency(gapTotal)})
            </Button>
          ) : null}
        </StatCard>
        <StatCard
          label="Przychody w miesiącu"
          value={formatCurrency(data?.incomeThisMonth ?? 0)}
          tone="positive"
          icon={TrendingUp}
          hint={
            Number(data?.plannedIncome) > 0
              ? `Plan: jeszcze ${formatCurrency(data?.plannedIncome ?? 0)} zaplanowanych wpływów.`
              : "Wpływy na konta w budżecie."
          }
        />
        <StatCard
          label="Wydano w miesiącu"
          value={formatCurrency(totalSpent)}
          tone="negative"
          icon={ArrowDownRight}
          hint={
            previousMatches
              ? `W ${getMonthLabel(previousYear, previousMonth)}: ${formatCurrency(spentOf(previousData?.totalActivity ?? 0))}.`
              : "Suma wydatków z kopert."
          }
        >
          {Number(data?.plannedExpense) > 0 ? (
            <p className="text-xs text-muted-foreground">Plan: jeszcze {formatCurrency(data?.plannedExpense ?? 0)} rachunków do wprowadzenia.</p>
          ) : null}
        </StatCard>
        <StatCard
          label="Saldo kont w budżecie"
          value={formatCurrency(data?.onBudgetBalance ?? 0)}
          tone="info"
          icon={Landmark}
          help="Suma sald kont oznaczonych „w budżecie” (konto, gotówka, oszczędności). Powinna równać się Do rozdzielenia + dostępne w kopertach."
          hint={
            accountsBudgetCheck?.matches
              ? "Zgadza się z kopertami."
              : accountsBudgetCheck
                ? "Nie zgadza się z kopertami — szczegóły poniżej."
                : "Konta w budżecie."
          }
        />
      </div>

      {/* Alerty */}
      {hasAlerts ? (
        <div className="space-y-2">
          {isError && (
            <div className="rounded-lg border border-warning/40 bg-card p-3 text-sm">
              <p className="font-medium">Nie udało się odświeżyć kopert</p>
              <p className="mt-1 text-muted-foreground">
                {error instanceof Error ? error.message : "Sprawdź połączenie i spróbuj ponownie."}
              </p>
              <Button className="mt-2" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
                {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
              </Button>
            </div>
          )}
          {rtaWarning && <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{rtaWarning}</p>}
          {accountsBudgetCheck && !accountsBudgetCheck.matches && !isFetching && <AccountsBudgetCheckBanner check={accountsBudgetCheck} />}
          {unfundedCards.map((card) => (
            <div key={card.accountId} className="rounded-lg border border-warning/40 bg-card px-3 py-2 text-sm text-warning">
              <p>{creditCardFundingBanner(card)}</p>
              {card.overspent > 0.004 && <p className="mt-1">{creditCardOverspendNote(card)}</p>}
              {card.categoryId && (
                <button type="button" className="mt-2 font-medium underline" onClick={() => revealPaymentCategory(card.categoryId)}>
                  Przejdź do kategorii „Płatność: {card.accountName}”
                </button>
              )}
            </div>
          ))}
          {uncategorized > 0 && (
            <Link
              href={uncategorizedQueueHref(year, month)}
              className="block rounded-lg border border-warning/40 bg-card px-3 py-2 text-sm text-warning hover:bg-warning/5"
            >
              {formatTransactionCount(uncategorized)} bez kategorii — przypisz koperty, żeby wydatki trafiły do planu.
            </Link>
          )}
        </div>
      ) : null}

      {data && data.onBudgetBalance === 0 && data.incomeThisMonth === 0 && (
        <Explainer title="Pierwsza sesja — od czego zacząć?" defaultOpen>
          <ol className="list-decimal space-y-1 pl-4">
            <li>
              Otwórz{" "}
              <Link className="text-primary underline" href="/setup">
                kreator startu
              </Link>{" "}
              i wpisz saldo każdego konta (albo wczytaj dane przykładowe).
            </li>
            <li>
              Kwota trafia do <strong>Do rozdzielenia</strong> — przydziel ją do kopert, aż zostanie 0 zł.
            </li>
            <li>
              Dodaj{" "}
              <Link className="text-primary underline" href="/transactions">
                wydatek
              </Link>{" "}
              z kategorią. <strong>Dostępne</strong> w kopercie spadnie.
            </li>
          </ol>
        </Explainer>
      )}

      {/* Plan miesiąca: podsumowanie */}
      <div className="overflow-hidden rounded-xl border bg-card shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-4 sm:px-5">
          <div>
            <h3 className="text-base font-semibold">Plan budżetu — {getMonthLabel(year, month)}</h3>
            <p className="text-xs text-muted-foreground">Plan to kwoty przydzielone do kopert; wykonanie to wydatki, które z nich zeszły.</p>
          </div>
          <div className="grid grid-cols-3 gap-4 text-right">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Plan łącznie</p>
              <p className="tnum text-base font-bold">{formatCurrency(totalAllocated)}</p>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Wykonanie</p>
              <p className="tnum text-base font-bold">{formatCurrency(totalSpent)}</p>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Różnica</p>
              <p className={cn("tnum text-base font-bold", difference < 0 ? "text-destructive" : "text-success")}>{formatCurrency(difference)}</p>
            </div>
          </div>
        </div>
        {totalAllocated > 0 ? (
          <div className="border-b px-4 py-3 sm:px-5">
            <RealizationBar percent={realization} />
          </div>
        ) : null}

        {/* Nagłówek tabeli */}
        <div className="hidden grid-cols-12 gap-3 border-b bg-muted/50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground md:grid md:px-5">
          <div className="col-span-4">Koperta</div>
          <div className="col-span-2 flex items-center justify-end gap-1 text-right">
            Plan
            <HelpTip title="Plan (przydzielone)">Ile pieniędzy przypisałeś do koperty w tym miesiącu. Kliknij kwotę, żeby zmienić.</HelpTip>
          </div>
          <div className="col-span-2 flex items-center justify-end gap-1 text-right">
            Wykonanie
            <HelpTip title="Wykonanie (wydatki)">Suma wydatków zapisanych w tej kopercie w tym miesiącu. Zwroty ją zmniejszają.</HelpTip>
          </div>
          <div className="col-span-2 flex items-center justify-end gap-1 text-right">
            Dostępne
            <HelpTip title="Dostępne">Ile jeszcze możesz wydać: zaległość z poprzedniego miesiąca + plan − wykonanie ± przeniesienia. Czerwone = koperta na minusie.</HelpTip>
          </div>
          <div className="col-span-2 text-right">Realizacja</div>
        </div>

        {groups.map((group) => {
          const groupSpent = spentOf(group.activity);
          const groupPct = group.assigned > 0 ? percentOf(groupSpent, group.assigned) : NaN;
          const isCollapsed = collapsed.has(group.groupName);
          return (
            <div key={group.groupName}>
              <div className="grid grid-cols-12 items-center gap-3 border-b bg-muted/30 px-4 py-2.5 text-sm font-semibold md:px-5">
                <button
                  type="button"
                  className="col-span-8 flex items-center gap-2 text-left md:col-span-4"
                  aria-expanded={!isCollapsed}
                  onClick={() => {
                    const next = new Set(collapsed);
                    if (next.has(group.groupName)) next.delete(group.groupName);
                    else next.add(group.groupName);
                    setCollapsed(next);
                  }}
                >
                  <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", isCollapsed && "-rotate-90")} />
                  <span className="truncate">{group.groupName}</span>
                  <span className="text-xs font-normal text-muted-foreground">({group.categories?.length ?? 0})</span>
                </button>
                <div className="col-span-4 text-right tnum md:hidden">
                  <span className={cn(group.available < 0 ? "text-destructive" : "text-muted-foreground")}>{formatCurrency(group.available)}</span>
                </div>
                <div className="col-span-2 hidden text-right tnum md:block">{formatCurrency(group.assigned)}</div>
                <div className="col-span-2 hidden text-right tnum md:block">{formatCurrency(groupSpent)}</div>
                <div className={cn("col-span-2 hidden text-right tnum md:block", group.available < 0 && "text-destructive")}>
                  {formatCurrency(group.available)}
                </div>
                <div className="col-span-2 hidden md:block">
                  {Number.isFinite(groupPct) ? <RealizationBar percent={groupPct} size="sm" /> : <span className="block text-right text-xs font-normal text-muted-foreground">—</span>}
                </div>
              </div>

              {!isCollapsed &&
                (group.categories ?? []).map((row) => {
                  if (!row?.category?.id) return null;
                  const overBudget = row.available < 0;
                  const unfunded = row.upcoming > 0 && row.available + 0.0001 < row.upcoming;
                  const spent = spentOf(row.activity);
                  const pct = row.assigned > 0 ? percentOf(spent, row.assigned) : spent > 0 ? Infinity : NaN;
                  const previousSpent = previousActivityByCategory.get(row.category.id) ?? 0;
                  const card = (data?.creditCards ?? []).find((status) => status.categoryId === row.category.id);
                  return (
                    <div
                      key={row.category.id}
                      id={`budget-category-${row.category.id}`}
                      className="grid grid-cols-12 items-center gap-x-3 gap-y-2 border-b px-4 py-3 transition-colors last:border-b-0 hover:bg-muted/30 md:px-5"
                    >
                      <button type="button" onClick={() => setSelected(row)} className="col-span-8 min-w-0 text-left md:col-span-4">
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-base">
                            <CategoryIcon icon={row.category.icon} size="sm" />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate font-medium leading-5">{row.category.name}</span>
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {row.leftover !== 0 ? `z poprz. mies.: ${formatCurrency(row.leftover)}` : previousSpent > 0 ? `poprz. mies. wydano ${formatCurrency(previousSpent)}` : "bez zaległości"}
                              {unfunded ? ` · plan ${formatCurrency(row.upcoming)}` : ""}
                            </span>
                            {card ? <span className="block text-[11px] text-muted-foreground">{creditCardRowStatus(card)}</span> : null}
                          </span>
                        </div>
                      </button>

                      <button type="button" onClick={() => setSelected(row)} className="col-span-4 text-right md:hidden">
                        <p className="mb-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">Dostępne</p>
                        <p className={cn("tnum font-semibold", overBudget ? "text-destructive" : row.available > 0 ? "text-success" : "text-muted-foreground")}>
                          {formatCurrency(row.available)}
                        </p>
                      </button>

                      <div className="col-span-6 md:col-span-2">
                        <p className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground md:hidden">Plan</p>
                        <AssignedInput categoryId={row.category.id} year={year} month={month} value={row.assigned} />
                      </div>
                      <button type="button" onClick={() => setSelected(row)} className="col-span-6 text-right text-sm md:col-span-2">
                        <p className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground md:hidden">Wykonanie</p>
                        <Money amount={spent} className="font-medium" />
                        {row.activity > 0.004 ? <span className="block text-[10px] text-success">zwrot {formatCurrency(row.activity)}</span> : null}
                      </button>
                      <button type="button" onClick={() => setSelected(row)} className="col-span-2 hidden text-right md:block">
                        <p className={cn("tnum font-semibold", overBudget ? "text-destructive" : row.available > 0 ? "text-success" : "text-muted-foreground")}>
                          {formatCurrency(row.available)}
                        </p>
                        {unfunded && <p className="text-[11px] text-warning">Brakuje {formatCurrency(row.upcoming - row.available)}</p>}
                      </button>
                      <div className="col-span-12 md:col-span-2">
                        {Number.isFinite(pct) ? (
                          <RealizationBar percent={pct} size="sm" />
                        ) : pct === Infinity ? (
                          <div className="flex items-center justify-end gap-2">
                            <Badge variant="destructive">bez planu</Badge>
                          </div>
                        ) : (
                          <p className="text-right text-xs text-muted-foreground">—</p>
                        )}
                        {unfunded && <p className="text-[11px] text-warning md:hidden">Brakuje {formatCurrency(row.upcoming - row.available)}</p>}
                      </div>
                    </div>
                  );
                })}
            </div>
          );
        })}

        {groups.length === 0 && (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {isError ? "Koperty pojawią się tutaj po ponownym wczytaniu budżetu." : "Brak kopert. Dodaj pierwszą kategorię, żeby zacząć przydzielać pieniądze."}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
          <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            Dodaj kopertę
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link href="/categories">
              <PiggyBank className="h-4 w-4" />
              Zarządzaj kategoriami
            </Link>
          </Button>
        </div>
      </div>

      <Explainer title="Jak czytać tę tabelę?">
        <p>
          <strong>Plan</strong> to kwota przydzielona do koperty w tym miesiącu (możesz ją wpisać w polu). <strong>Wykonanie</strong> to suma wydatków
          z tej koperty. <strong>Dostępne</strong> uwzględnia jeszcze to, co zostało z poprzedniego miesiąca, i przeniesienia między kopertami.
        </p>
        <p>
          <strong>Realizacja</strong> = wykonanie ÷ plan. Zielony pasek — poniżej 85 %, bursztynowy — blisko limitu, czerwony — plan przekroczony.
          „Bez planu” oznacza wydatki w kopercie, do której nic nie przydzielono.
        </p>
        <p>
          Kliknij nazwę koperty, żeby zobaczyć jej transakcje, przenieść pieniądze albo ustawić cel. „Zasil braki” dopełnia koperty, które mają zaplanowane
          rachunki bez pokrycia.
        </p>
      </Explainer>

      {selectedRow && (
        <CategoryPanel
          row={selectedRow}
          year={year}
          month={month}
          readyToAssign={readyToAssign}
          categories={allRows}
          open={!!selected}
          onOpenChange={(open) => !open && setSelected(null)}
        />
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-x-hidden overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nowa koperta</DialogTitle>
          </DialogHeader>
          <div className="min-w-0 space-y-3">
            <div>
              <Label htmlFor="budget-envelope-name">Nazwa koperty</Label>
              <Input id="budget-envelope-name" value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="np. Prezent dla mamy" />
            </div>
            <CategoryEmojiPicker value={catIcon} onChange={setCatIcon} id="budget-envelope-icon" nameHint={catName} />
            <EnvelopeGroupPicker
              id="budget-envelope-group"
              groups={groupOptions}
              value={selectedGroup}
              onChange={setGroupName}
              onGroupsChange={(next) => {
                setDraftGroups(next.filter((name) => !groups.some((group) => group.groupName === name)));
                const created = next.find((name) => !groupOptions.includes(name));
                if (created) setGroupName(created);
              }}
            />
            <Button
              className="w-full"
              disabled={!catName.trim() || !selectedGroup}
              onClick={async () => {
                const res = await fetch("/api/categories", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ group_name: selectedGroup, name: catName.trim(), icon: catIcon }),
                });
                if (!res.ok) {
                  toast.error("Nie udało się dodać koperty");
                  return;
                }
                toast.success("Dodano kopertę");
                setCatName("");
                setCatIcon(DEFAULT_CATEGORY_ICON);
                setAddOpen(false);
                queryClient.invalidateQueries({ queryKey: ["budget"] });
                queryClient.invalidateQueries({ queryKey: ["categories"] });
              }}
            >
              Dodaj
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BudgetSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-live="polite" aria-busy="true">
      <div className="flex items-center justify-between">
        <div className="h-9 w-64 animate-pulse rounded-full bg-muted" />
        <div className="h-6 w-32 animate-pulse rounded-full bg-muted" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="flex items-center justify-between border-b px-4 py-3 last:border-b-0">
            <div className="h-4 w-40 animate-pulse rounded bg-muted" />
            <div className="h-4 w-24 animate-pulse rounded bg-muted" />
          </div>
        ))}
      </div>
      <p className="text-center text-sm text-muted-foreground">Ładowanie budżetu…</p>
    </div>
  );
}
