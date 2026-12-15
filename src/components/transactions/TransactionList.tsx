"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Camera,
  ChevronRight,
  CalendarClock,
  Pencil,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { CategoryIcon } from "@/components/envelopes/CategoryIcon";
import { StatCard } from "@/components/StatCard";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useTransactions,
  useBulkUpdateCategory,
  useBulkDeleteTransactions,
  useApplyCategoryMap,
  usePairOwnTransfers,
} from "@/hooks/use-transactions";
import { isTransferTx } from "@/lib/budget";
import { suggestedUpdatesForUncategorized } from "@/lib/categorize";
import { formatCurrency, formatDateShort, formatTransactionDeleteCount } from "@/lib/format";
import { displayPayee } from "@/lib/display-payee";
import { needsSubaccountTarget, SUBACCOUNT_TRANSFER_LABEL } from "@/lib/subaccount-detect";
import { needsCardTopUpSource } from "@/lib/transfer-scan";
import {
  accountActivitySummary,
  CATEGORY_QUERY_PARAM,
  groupTransactionsByMonth,
  LEDGER_SORT_OPTIONS,
  type LedgerSort,
  matchesActivityBucket,
  matchesCategoryFilter,
  matchesLedgerKind,
  needsBudgetCategory,
  sortLedgerRows,
  transactionAmountClass,
  transactionRegisterHint,
  transferDirectionLabel,
} from "@/lib/transaction-list";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { useFamily } from "@/hooks/use-family";
import { useQuery } from "@tanstack/react-query";
import {
  TRANSACTION_QUERY_PARAM,
  readTransactionQueryId,
  setTransactionQueryPath,
  transactionRowAriaLabel,
} from "@/lib/transaction-detail";
import { TransactionDetail } from "./TransactionDetail";
import { PlanForm } from "@/components/plan/PlanForm";
import { useEnterScheduled, useScheduledTransactions } from "@/hooks/use-scheduled";
import { frequencyLabel } from "@/lib/payments";
import { todayIso } from "@/lib/format";
import {
  matchesPlanFilter,
  paidKeysFromLedger,
  plannedDisplayAmount,
  plannedItems,
  plannedRangeForView,
  plannedTotals,
  planSearchHaystack,
  type PlannedItem,
} from "@/lib/plan";
import type { Account, ScheduledTransaction, Transaction } from "@/lib/types";
import { toast } from "sonner";

interface TransactionListProps {
  year?: number;
  month?: number;
  accountId?: string;
  categoryId?: string;
}

export function TransactionList({ year, month, accountId, categoryId }: TransactionListProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { data: transactions, isLoading } = useTransactions({
    year,
    month,
    accountId,
    categoryId,
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState("");
  const txParam = searchParams.get(TRANSACTION_QUERY_PARAM);
  // Kliknięty wiersz — zapas na czas, gdy lista nie zawiera transakcji o tym id (np. inny miesiąc).
  const [pickedDetail, setPickedDetail] = useState<Transaction | null>(null);
  const [detailId, setDetailId] = useState<string | null>(() => readTransactionQueryId(searchParams));
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState(searchParams.get("filter") ?? "all");
  const [sort, setSort] = useState<LedgerSort>("date");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(
    () => categoryId ?? searchParams.get(CATEGORY_QUERY_PARAM)
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ScheduledTransaction | null>(null);
  const bulkUpdate = useBulkUpdateCategory();
  const bulkDelete = useBulkDeleteTransactions();
  const applyRules = useApplyCategoryMap();
  const pairTransfers = usePairOwnTransfers();
  const enterScheduled = useEnterScheduled();
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const { data: scheduled } = useScheduledTransactions();

  const { data: categories } = useQuery({
    queryKey: ["categories", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("budget_categories")
        .select("*")
        .eq("family_id", familyData!.family.id);
      return data ?? [];
    },
  });

  const { data: accounts } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("accounts")
        .select("*")
        .eq("family_id", familyData!.family.id)
        .order("created_at");
      return (data ?? []) as Account[];
    },
  });

  const accountScoped = Boolean(accountId);
  const allMonths = year == null || month == null;

  const toggleSelect = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const handleBulkUpdate = async () => {
    if (!bulkCategory || selected.size === 0) return;
    await bulkUpdate.mutateAsync({
      ids: Array.from(selected),
      categoryId: bulkCategory,
    });
    setSelected(new Set());
  };

  const handleBulkDelete = async () => {
    if (selected.size === 0 || bulkDelete.isPending) return;
    try {
      await bulkDelete.mutateAsync(Array.from(selected));
      setSelected(new Set());
      setConfirmOpen(false);
    } catch {
      /* toast from hook */
    }
  };

  const ruleUpdates = useMemo(
    () => suggestedUpdatesForUncategorized(transactions ?? []),
    [transactions]
  );

  const handleApplyRules = async () => {
    if (ruleUpdates.length === 0) return;
    await applyRules.mutateAsync(ruleUpdates);
  };

  const summaryOptions = useMemo(
    () => ({ accounts: accounts ?? [], categories: categories ?? [], accountScoped }),
    [accounts, categories, accountScoped]
  );

  /** Rows matching search + account, before the kind filter: what the summary cards add up. */
  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (transactions ?? []).filter((t) => {
      if (!matchesCategoryFilter(t, categoryFilter)) return false;
      if (!q) return true;
      const title = displayPayee(t.payee, t.memo);
      return (
        title.toLowerCase().includes(q) ||
        t.payee.toLowerCase().includes(q) ||
        (t.memo ?? "").toLowerCase().includes(q) ||
        (t.category?.name ?? "").toLowerCase().includes(q) ||
        (t.account?.name ?? "").toLowerCase().includes(q) ||
        transferDirectionLabel(t, accounts ?? []).toLowerCase().includes(q)
      );
    });
  }, [transactions, query, accounts, categoryFilter]);

  const filteredCategory = categoryFilter ? (categories ?? []).find((c) => c.id === categoryFilter) : undefined;

  const visible = useMemo(
    () =>
      searched.filter((t) => {
        // Przychody / Wydatki: the same rows the cards sum, not just the sign.
        if (kind === "income" || kind === "expense") return matchesActivityBucket(t, kind, summaryOptions);
        return matchesLedgerKind(t, kind);
      }),
    [searched, kind, summaryOptions]
  );

  const toggleKind = (next: "income" | "expense") => setKind((prev) => (prev === next ? "all" : next));

  const monthGroups = useMemo(() => {
    // Sortowanie po kwocie działa wewnątrz miesiąca, żeby grupy zostały w porządku chronologicznym.
    const groups = allMonths
      ? groupTransactionsByMonth(visible)
      : [{ key: "single", year: year ?? 0, month: month ?? 0, label: "", items: visible }];
    return sort === "date" ? groups : groups.map((group) => ({ ...group, items: sortLedgerRows(group.items, sort) }));
  }, [allMonths, visible, year, month, sort]);

  const planned = useMemo(() => {
    const range = plannedRangeForView(year, month, todayIso());
    const q = query.trim().toLowerCase();
    return plannedItems({
      scheduled: scheduled ?? [],
      from: range.from,
      to: range.to,
      paidKeys: paidKeysFromLedger(transactions ?? []),
      accountId,
    }).filter((item) => {
      if (!matchesPlanFilter(item, kind)) return false;
      if (!q) return true;
      return planSearchHaystack(item, categories ?? [], accounts ?? []).includes(q);
    });
  }, [scheduled, year, month, transactions, accountId, kind, query, categories, accounts]);

  const planSummary = useMemo(() => plannedTotals(planned, accounts ?? []), [planned, accounts]);

  const accountSummary = useMemo(
    () => accountActivitySummary(searched, summaryOptions),
    [searched, summaryOptions]
  );

  const allVisibleSelected = visible.length > 0 && visible.every((t) => selected.has(t.id));
  const someVisibleSelected = visible.some((t) => selected.has(t.id));

  const openDetail = (t: Transaction) => {
    setPickedDetail(t);
    setDetailId(t.id);
    router.replace(setTransactionQueryPath(pathname, searchParams.toString(), t.id), { scroll: false });
  };

  const closeDetail = () => {
    setPickedDetail(null);
    setDetailId(null);
    router.replace(setTransactionQueryPath(pathname, searchParams.toString(), null), { scroll: false });
  };

  // Zmiana ?tx= w adresie (wstecz/dalej, link) otwiera lub zamyka szczegół — synchronizacja podczas renderu.
  const [seenTxParam, setSeenTxParam] = useState(txParam);
  if (txParam !== seenTxParam) {
    setSeenTxParam(txParam);
    const fromUrl = txParam?.trim() || null;
    setDetailId(fromUrl);
    if (!fromUrl) setPickedDetail(null);
  }

  // Świeży obiekt z listy ma pierwszeństwo (odświeżenie po edycji), kliknięty wiersz jest zapasem.
  const detail = detailId
    ? ((transactions ?? []).find((t) => t.id === detailId) ??
      (pickedDetail?.id === detailId ? pickedDetail : null))
    : null;

  const toggleSelectAll = (checked: boolean | "indeterminate") => {
    if (checked) {
      const next = new Set(selected);
      for (const t of visible) next.add(t.id);
      setSelected(next);
      return;
    }
    const next = new Set(selected);
    for (const t of visible) next.delete(t.id);
    setSelected(next);
  };

  const openPlan = (scheduledId: string) => {
    setEditingRule((scheduled ?? []).find((rule) => rule.id === scheduledId) ?? null);
    setPlanOpen(true);
  };

  const enterPlan = (item: PlannedItem) => {
    enterScheduled.mutate(
      { scheduledId: item.scheduledId, dueDate: item.date },
      {
        onSuccess: () => toast.success("Wprowadzono do rejestru"),
        onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd wprowadzania"),
      }
    );
  };

  if (isLoading) {
    return (
      <>
        <p className="p-4 text-center text-muted-foreground">Ładowanie...</p>
        {detailId ? (
          <TransactionDetail
            transaction={detail}
            transactionId={detailId}
            onOpenChange={(open) => !open && closeDetail()}
          />
        ) : null}
      </>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Szukaj (sklep, notatka, konto)"
          className="min-w-[180px] flex-1"
        />
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Wszystkie</SelectItem>
            <SelectItem value="expense">Wydatki</SelectItem>
            <SelectItem value="income">Przychody</SelectItem>
            <SelectItem value="transfer">Transfery</SelectItem>
            <SelectItem value="uncategorized">Bez kategorii</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(value) => setSort(value as LedgerSort)}>
          <SelectTrigger className="w-[200px]" aria-label="Sortowanie">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LEDGER_SORT_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {categoryFilter && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setCategoryFilter(null)}
            title="Pokazano tylko tę kategorię · kliknij, żeby wrócić do wszystkich"
            aria-label="Wyłącz filtr kategorii"
          >
            Kategoria: {filteredCategory ? `${filteredCategory.icon} ${filteredCategory.name}` : "…"}
            <X className="ml-1 h-3.5 w-3.5" />
          </Button>
        )}
        {ruleUpdates.length > 0 && (
          <Button variant="outline" size="sm" onClick={handleApplyRules} disabled={applyRules.isPending}>
            Zastosuj reguły ({ruleUpdates.length})
          </Button>
        )}
        {!accountScoped && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => pairTransfers.mutate()}
            disabled={pairTransfers.isPending}
            title="Przelewy między własnymi kontami z wyciągów łączy w jeden transfer, zamiast liczyć je jako wydatek i przychód"
          >
            <ArrowLeftRight className="mr-1 h-4 w-4" />
            {pairTransfers.isPending ? "Parowanie…" : "Sparuj przelewy własne"}
          </Button>
        )}
      </div>
      {searched.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <StatCard
            label={accountScoped ? "Wpływy" : "Przychody"}
            value={formatCurrency(accountSummary.income)}
            tone="positive"
            icon={ArrowDownLeft}
            className="p-3 sm:p-4"
            valueClassName="text-xl"
            onClick={() => toggleKind("income")}
            active={kind === "income"}
            hint="Kliknij, żeby zobaczyć transakcje składające się na tę kwotę"
            activeHint="Pokazano tylko te transakcje · kliknij, żeby wrócić do wszystkich"
          />
          <StatCard
            label="Wydatki"
            value={formatCurrency(Math.abs(accountSummary.expense))}
            tone="negative"
            icon={ArrowUpRight}
            className="p-3 sm:p-4"
            valueClassName="text-xl"
            onClick={() => toggleKind("expense")}
            active={kind === "expense"}
            hint="Kliknij, żeby zobaczyć transakcje składające się na tę kwotę"
            activeHint="Pokazano tylko te transakcje · kliknij, żeby wrócić do wszystkich"
          />
          <StatCard
            label={accountScoped ? "Zmiana na koncie" : "Saldo okresu"}
            value={formatCurrency(accountScoped ? accountSummary.net : accountSummary.income + accountSummary.expense)}
            tone="info"
            icon={Wallet}
            className="p-3 sm:p-4"
            valueClassName={cn(
              "text-xl",
              (accountScoped ? accountSummary.net : accountSummary.income + accountSummary.expense) < 0 && "text-destructive"
            )}
            hint={
              accountScoped
                ? accountSummary.transferIn !== 0 || accountSummary.transferOut !== 0
                  ? `Z transferami: ${formatCurrency(accountSummary.transferOut)} / ${formatCurrency(accountSummary.transferIn)}`
                  : "Wpływy minus wydatki na tym koncie"
                : "Konta budżetowe, bez transferów i korekt salda — jak w Przepływach"
            }
          />
        </div>
      )}
      {planned.length > 0 && (
        <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-2 text-sm">
          <p className="font-medium">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {allMonths ? "Plan na 90 dni" : "Plan w tym miesiącu"}
            </span>
            {" · "}przychody{" "}
            <span className="text-success">{formatCurrency(planSummary.income)}</span>
            {" · "}
            wydatki {formatCurrency(planSummary.expense)}
          </p>
          <p className="text-xs text-muted-foreground">Nie rusza salda, dopóki nie klikniesz Wprowadź.</p>
        </div>
      )}
      {visible.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 p-3">
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={allVisibleSelected ? true : someVisibleSelected ? "indeterminate" : false}
              disabled={bulkDelete.isPending}
              onCheckedChange={toggleSelectAll}
              aria-label="Zaznacz wszystkie"
            />
            <span className="text-sm">
              {selected.size > 0 ? `Zaznaczono: ${selected.size}` : "Zaznacz wszystkie"}
            </span>
          </label>
          {selected.size > 0 && (
            <>
              <Select value={bulkCategory} onValueChange={setBulkCategory}>
                <SelectTrigger className="min-w-[160px] flex-1">
                  <SelectValue placeholder="Przypisz kategorię" />
                </SelectTrigger>
                <SelectContent>
                  {categories?.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.icon} {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" onClick={handleBulkUpdate} disabled={!bulkCategory || bulkUpdate.isPending}>
                {bulkUpdate.isPending ? "Zapisywanie…" : "Zastosuj"}
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="destructive"
            className="ml-auto"
            disabled={selected.size === 0 || bulkDelete.isPending}
            onClick={() => {
              bulkDelete.reset();
              setConfirmOpen(true);
            }}
          >
            <Trash2 className="h-4 w-4" />
            Usuń zaznaczone
          </Button>
        </div>
      )}
      {bulkDelete.isError && (
        <p className="text-sm text-destructive" role="alert">
          {bulkDelete.error instanceof Error ? bulkDelete.error.message : "Nie udało się usunąć transakcji"}
        </p>
      )}

      <div className="space-y-4">
        {planned.length > 0 && (
          <div className="space-y-2">
            <h3 className="px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {allMonths ? "Zaplanowane (90 dni)" : "Zaplanowane w tym miesiącu"}
            </h3>
            {planned.map((item) => {
              const amount = plannedDisplayAmount(item, accountId);
              const category = (categories ?? []).find((row) => row.id === item.categoryId);
              const account = (accounts ?? []).find((row) => row.id === item.accountId);
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 rounded-xl border border-dashed bg-card/60 px-3 py-2"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground" aria-hidden>
                    <CalendarClock className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-medium">{item.payee}</p>
                      <Badge variant="neutral" className="uppercase tracking-wide">
                        Plan
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {formatDateShort(item.date)}
                      {item.kind === "income"
                        ? " · Do rozdzielenia"
                        : item.kind === "transfer"
                          ? " · Transfer"
                          : category
                            ? ` · ${category.icon} ${category.name}`
                            : " · Bez koperty"}
                      {account ? ` · ${account.name}` : ""}
                      {` · ${frequencyLabel(item.frequency, item.intervalDays)}`}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "tnum shrink-0 font-semibold",
                      item.kind === "income" || amount > 0
                        ? "text-success"
                        : item.kind === "transfer"
                          ? "text-muted-foreground"
                          : "text-destructive"
                    )}
                  >
                    {formatCurrency(amount)}
                  </span>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={enterScheduled.isPending || !item.canEnter}
                      title={
                        item.canEnter
                          ? "Zapisz jako transakcję"
                          : "Najpierw wprowadź wcześniejszy termin z tego planu"
                      }
                      onClick={() => enterPlan(item)}
                    >
                      Wprowadź
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edytuj plan ${item.payee}`}
                      onClick={() => openPlan(item.scheduledId)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {monthGroups.map((group) => (
          <div key={group.key} className="space-y-2">
            {group.label ? (
              <h3 className="px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{group.label}</h3>
            ) : null}
            {group.items.map((t) => {
          const title = displayPayee(t.payee, t.memo);
          const transfer = isTransferTx(t);
          const direction = transfer ? transferDirectionLabel(t, accounts ?? []) : "";
          const income = !transfer && Number(t.amount) > 0;
          const initials = t.profile?.display_name?.slice(0, 2).toUpperCase();
          const subaccountKind = needsSubaccountTarget(t);
          // Zasilenie kartą, dla którego automat nie ustalił konta źródłowego — to nie przychód.
          const cardTopUp = needsCardTopUpSource(t);
          const uncategorized = !t.payment_unconfirmed && !subaccountKind && !cardTopUp && needsBudgetCategory(t);
          return (
          <div
            key={t.id}
            className={cn(
              "flex items-stretch gap-2 rounded-xl border bg-card transition-colors hover:bg-muted/30",
              (t.payment_unconfirmed || subaccountKind || cardTopUp) &&
                "border-destructive/60 bg-destructive/5 hover:bg-destructive/10",
              uncategorized && "border-warning/60 bg-warning/[0.07] hover:bg-warning/[0.12]"
            )}
          >
            <div
              className="flex items-center pl-3"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Checkbox
                checked={selected.has(t.id)}
                disabled={bulkDelete.isPending}
                onCheckedChange={() => toggleSelect(t.id)}
                aria-label={`Zaznacz ${title}`}
              />
            </div>
            <button
              type="button"
              onClick={() => openDetail(t)}
              aria-label={transactionRowAriaLabel(title)}
              className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 text-left"
            >
              <span
                aria-hidden
                className={cn(
                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                  transfer
                    ? "bg-muted text-muted-foreground"
                    : income && !t.category
                      ? "bg-success/12 text-success"
                      : t.category
                        ? "bg-accent"
                        : uncategorized
                          ? "bg-warning/15 text-warning"
                          : "bg-muted text-muted-foreground"
                )}
              >
                {transfer ? (
                  <ArrowLeftRight className="h-4 w-4" />
                ) : t.category ? (
                  <CategoryIcon icon={t.category.icon} size="sm" />
                ) : income ? (
                  <ArrowDownLeft className="h-4 w-4" />
                ) : (
                  <span className="text-sm font-semibold">?</span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate font-medium">{title}</p>
                  {t.receipt_url && (
                    <Camera className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Paragon" />
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {formatDateShort(t.date)}
                  {transfer
                    ? ` · Transfer · ${direction}`
                    : ` · ${transactionRegisterHint(t)}`}
                  {!transfer && t.account && ` · ${t.account.type === "cash" ? "💵 " : "🏦 "}${t.account.name}`}
                  {initials ? ` · ${initials}` : ""}
                  {t.payment_unconfirmed && (
                    <span className="font-medium text-destructive"> · Brak w banku — gotówka?</span>
                  )}
                  {subaccountKind && (
                    <span className="font-medium text-destructive">
                      {" "}
                      · {SUBACCOUNT_TRANSFER_LABEL[subaccountKind]} —{" "}
                      {subaccountKind === "vat" ? "do przeksięgowania" : "wybierz konto"}
                    </span>
                  )}
                  {cardTopUp && (
                    <span className="font-medium text-destructive"> · Zasilenie kartą — wskaż konto</span>
                  )}
                  {t.cleared === false && (
                    <span className="font-medium text-amber-600 dark:text-amber-400">
                      {" "}
                      · Blokada — czeka na zaksięgowanie
                    </span>
                  )}
                </p>
              </div>
              <span className={cn("tnum shrink-0 font-semibold", transactionAmountClass(t, accountScoped))}>
                {formatCurrency(t.amount)}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </div>
          );
            })}
          </div>
        ))}
        {visible.length === 0 && (
          <div className="rounded-lg border border-dashed px-4 py-8 text-center">
            <p className="font-medium">
              {(transactions?.length ?? 0) === 0
                ? planned.length > 0
                  ? allMonths
                    ? "Brak zaksięgowanych transakcji"
                    : "Brak zaksięgowanych transakcji w tym okresie"
                  : allMonths
                    ? "Brak transakcji"
                    : "Brak transakcji w tym okresie"
                : "Brak wyników tego filtra"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {(transactions?.length ?? 0) === 0
                ? accountScoped
                  ? "Na tym koncie nie ma jeszcze ruchu. Transfer z innego konta pojawi się tu jako wpływ, a na tamtym jako wydatek."
                  : planned.length > 0
                    ? "Powyżej widać plan. Wprowadź go, gdy pieniądze naprawdę wpłyną albo zejdą, albo dodaj zwykłą transakcję."
                    : "Dodaj wydatek, przychód albo zaplanuj przyszłą wypłatę i rachunki. Możesz też wczytać CSV z mBank/PKO/ING albo dane przykładowe."
                : "Zmień wyszukiwanie, konto, miesiąc albo filtr."}
            </p>
            {(transactions?.length ?? 0) === 0 && !accountScoped && planned.length === 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button asChild variant="outline" size="sm">
                  <a href="/setup">Kreator startu</a>
                </Button>
                <Button variant="outline" size="sm" onClick={() => openPlan("")}>
                  Zaplanuj przychód lub wydatek
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* editingRule ustawia openPlan przy każdym otwarciu; zostaje przy zamykaniu, żeby pola
          nie znikały w trakcie animacji. */}
      <PlanForm open={planOpen} onOpenChange={setPlanOpen} editRule={editingRule} />

      <TransactionDetail
        transaction={detail}
        transactionId={detailId}
        onOpenChange={(open) => !open && closeDetail()}
      />

      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (bulkDelete.isPending) return;
          setConfirmOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Usunąć {formatTransactionDeleteCount(selected.size)}?
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Zaznaczone pozycje znikną z rejestru. Transfery zostaną usunięte z obu kont. Koperty i Do
              rozdzielenia przeliczą się po usunięciu. Tej operacji nie da się cofnąć.
            </p>
            {bulkDelete.isError && (
              <p className="text-sm text-destructive" role="alert">
                {bulkDelete.error instanceof Error
                  ? bulkDelete.error.message
                  : "Nie udało się usunąć transakcji"}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                disabled={bulkDelete.isPending}
                onClick={() => setConfirmOpen(false)}
              >
                Anuluj
              </Button>
              <Button
                variant="destructive"
                className="flex-1"
                disabled={selected.size === 0 || bulkDelete.isPending}
                onClick={handleBulkDelete}
              >
                {bulkDelete.isPending ? "Usuwanie…" : "Usuń zaznaczone"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
