"use client";

import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Landmark, Pencil, PiggyBank, Plus, Scale, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import { ChartCard, TrendChart, CHART_COLORS } from "@/components/charts";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useFamily } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency, formatDateShort, formatTransactionCount, getCurrentYearMonth, todayIso } from "@/lib/format";
import { BALANCE_TYPE_LABELS } from "@/lib/enable-banking-balance-labels";
import { accountFlowsFromTransactions, accountsAsOfMonth } from "@/lib/account-balances";
import { checkBudgetMonthAccounts, isOnBudget } from "@/lib/budget";
import { accountsWithCreditTruth, CREDIT_OVERPAY_MESSAGE, creditLedgerWouldGoPositive } from "@/lib/credit-cards";
import { OPENING_MEMO, OPENING_PAYEE } from "@/lib/opening-balance";
import { cardEndingsOf, parseCardEndingsInput } from "@/lib/card-endings";
import { ACCOUNT_TYPE_META, computeNetWorth, displayBalance, isLiabilityType } from "@/lib/wealth";
import { isQaLeftoverAccountName } from "@/lib/account-delete-policy";
import type { Account, Transaction } from "@/lib/types";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { TransactionList } from "@/components/transactions/TransactionList";
import { AccountsBudgetCheckBanner } from "@/components/budget/AccountsBudgetCheck";
import { useBudget } from "@/hooks/use-budget";
import Link from "next/link";

/** „1 zasilenie kartą”, „3 zasilenia kartą”, „5 zasileń kartą”. */
function formatCardTopUpCount(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 zasilenie kartą";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} zasilenia kartą`;
  return `${n} zasileń kartą`;
}

export default function AccountsPage() {
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState<Account | null>(null);
  const [reconcileOpen, setReconcileOpen] = useState<Account | null>(null);
  const [deleteOpen, setDeleteOpen] = useState<Account | null>(null);
  const [selected, setSelected] = useState<Account | null>(null);
  const [newBalance, setNewBalance] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("checking");
  const [onBudget, setOnBudget] = useState(true);
  const [opening, setOpening] = useState("");
  const [editName, setEditName] = useState("");
  const [editCards, setEditCards] = useState("");
  const [editType, setEditType] = useState<string>("checking");
  const [editOnBudget, setEditOnBudget] = useState(true);

  const { data: accounts, isLoading: accountsLoading } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("accounts")
        .select("*")
        .eq("family_id", familyData!.family.id)
        .order("created_at");
      if (error) throw new Error(error.message);
      return (data ?? []) as Account[];
    },
  });

  const { data: transactions } = useQuery({
    queryKey: ["account-history", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("transactions")
        .select("date, amount, account_id, cleared, payee, transfer_id, transfer_account_id")
        .eq("family_id", familyData!.family.id)
        .order("date");
      return data as Pick<
        Transaction,
        "date" | "amount" | "account_id" | "cleared" | "payee" | "transfer_id" | "transfer_account_id"
      >[];
    },
  });

  const createAccount = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, type, on_budget: onBudget }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : "Błąd tworzenia konta");
      }
      const created = json;

      const openingAmount = parseFloat(opening) || 0;
      if (openingAmount !== 0 && created?.id) {
        const signed = isLiabilityType(type) ? -Math.abs(openingAmount) : openingAmount;
        const { error: txError } = await supabase.from("transactions").insert({
          family_id: familyData!.family.id,
          account_id: created.id,
          amount: signed,
          payee: OPENING_PAYEE,
          memo: OPENING_MEMO,
          date: todayIso(),
          source: "manual",
          cleared: true,
        });
        if (txError) throw txError;
      }
    },
    onSuccess: () => {
      toast.success("Konto utworzone");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      setAddOpen(false);
      setName("");
      setOpening("");
      setOnBudget(true);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd tworzenia konta"),
  });

  const openEdit = (account: Account) => {
    setEditOpen(account);
    setEditName(account.name);
    setEditType(account.type);
    setEditOnBudget(isOnBudget(account));
    setEditCards(cardEndingsOf(account).join(", "));
  };

  const updateAccount = useMutation({
    mutationFn: async () => {
      if (!editOpen) return;
      const cards = parseCardEndingsInput(editCards);
      if (cards.invalid.length > 0) {
        throw new Error(`Końcówka karty to 4 cyfry (np. 7118), nie „${cards.invalid[0]}”`);
      }
      // Końcówki tylko gdy się zmieniły — stara baza bez kolumny nie dostaje ich przy każdej edycji.
      const cardsChanged = cards.endings.join(",") !== cardEndingsOf(editOpen).join(",");
      const res = await fetch(`/api/accounts/${editOpen.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          type: editType,
          on_budget: editOnBudget,
          ...(cardsChanged ? { card_endings: cards.endings } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : "Nie udało się zapisać konta");
      }
      return json as Account & { warning?: string; cardTopUps?: number; transfersPaired?: number };
    },
    onSuccess: (account) => {
      toast.success("Konto zapisane");
      if (account?.warning) toast.warning(account.warning, { duration: 15000 });
      if (account?.cardTopUps) {
        toast.success(`Sparowano ${formatCardTopUpCount(account.cardTopUps)} jako transfery z tego konta`);
      } else if (account?.transfersPaired) {
        toast.success(`Sparowano przelewy między własnymi kontami: ${account.transfersPaired}`);
      }
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["wealth"] });
      if (account && selected?.id === account.id) setSelected(account);
      setEditOpen(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Nie udało się zapisać konta"),
  });

  const reconcile = useMutation({
    mutationFn: async ({ account, balance }: { account: Account; balance: number }) => {
      const diff = balance - Number(account.balance);
      if (diff === 0) return;
      if (account.type === "credit" && creditLedgerWouldGoPositive(Number(account.balance), diff)) {
        throw new Error(CREDIT_OVERPAY_MESSAGE);
      }

      const { error: txError } = await supabase.from("transactions").insert({
        family_id: familyData!.family.id,
        account_id: account.id,
        amount: diff,
        payee: "Korekta salda",
        memo: "Uzgodnienie salda",
        date: todayIso(),
        source: "manual",
        cleared: true,
      });
      if (txError) throw txError;
    },
    onSuccess: () => {
      toast.success("Saldo zaktualizowane");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      setReconcileOpen(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd korekty salda"),
  });

  const deleteAccount = useMutation({
    mutationFn: async (account: Account) => {
      const related = (transactions ?? []).filter((tx) => tx.account_id === account.id).length;
      const force = related > 0 || isQaLeftoverAccountName(account.name);
      const res = await fetch(
        force ? `/api/accounts/${account.id}?force=1` : `/api/accounts/${account.id}`,
        { method: "DELETE" }
      );
      const json = await res.json();
      if (res.status === 409) {
        const retry = await fetch(`/api/accounts/${account.id}?force=1`, { method: "DELETE" });
        const retryJson = await retry.json();
        if (!retry.ok) {
          throw new Error(typeof retryJson.error === "string" ? retryJson.error : "Błąd usuwania konta");
        }
        return retryJson;
      }
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : "Błąd usuwania konta");
      }
      return json;
    },
    onSuccess: (_data, account) => {
      toast.success("Konto usunięte");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      if (selected?.id === account.id) setSelected(null);
      setDeleteOpen(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd usuwania konta"),
  });

  const deleteRelatedCount = deleteOpen
    ? (transactions ?? []).filter((tx) => tx.account_id === deleteOpen.id).length
    : 0;
  const deleteIsQa = deleteOpen ? isQaLeftoverAccountName(deleteOpen.name) : false;

  const truthfulAccounts = useMemo(
    () => accountsWithCreditTruth(accounts ?? [], transactions ?? []),
    [accounts, transactions]
  );
  const truthById = useMemo(
    () => new Map(truthfulAccounts.map((account) => [account.id, account])),
    [truthfulAccounts]
  );
  const onBudgetAccounts = truthfulAccounts.filter(isOnBudget);
  const trackingAccounts = truthfulAccounts.filter((a) => !isOnBudget(a));
  const wealth = computeNetWorth(truthfulAccounts);
  const onBudgetWealth = computeNetWorth(onBudgetAccounts);
  const trackingWealth = computeNetWorth(trackingAccounts);
  const { year: budgetYear, month: budgetMonth } = getCurrentYearMonth();
  const { data: budget, isSuccess: budgetReady } = useBudget(
    budgetYear,
    budgetMonth,
    Boolean(familyData?.family.id && accounts)
  );
  const accountsAsOfBudgetMonth =
    accounts && transactions
      ? accountsAsOfMonth(
          accounts,
          accountFlowsFromTransactions(transactions),
          budgetYear,
          budgetMonth
        )
      : undefined;
  const accountsBudgetCheck = budgetReady
    ? checkBudgetMonthAccounts(budget, accountsAsOfBudgetMonth)
    : null;

  const chartData = (() => {
    if (!accounts?.length || !transactions?.length) return [];
    const balances: Record<string, number> = {};
    onBudgetAccounts.forEach((a) => (balances[a.id] = 0));

    const byDate: Record<string, number> = {};
    for (const t of transactions) {
      if (balances[t.account_id] === undefined) continue;
      balances[t.account_id] += Number(t.amount);
      byDate[t.date] = Object.values(balances).reduce((s, b) => s + b, 0);
    }

    return Object.entries(byDate)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-30)
      .map(([date, balance]) => ({ date, balance }));
  })();

  const openReconcile = (shown: Account, prefill: number) => {
    setReconcileOpen(shown);
    setNewBalance(String(prefill));
  };

  const renderAccount = (account: Account) => {
    const shown = truthById.get(account.id) ?? account;
    const liability = isLiabilityType(account.type);
    const balance = displayBalance(shown);
    const bankBalance =
      account.bank_balance === null || account.bank_balance === undefined ? null : Number(account.bank_balance);
    const bankDiff = bankBalance === null ? null : Math.round((bankBalance - Number(shown.balance)) * 100) / 100;
    const bankMismatch = bankDiff !== null && Math.abs(bankDiff) >= 0.01;
    return (
      <Card key={account.id} className={cn(selected?.id === account.id && "ring-2 ring-primary/40")}>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setSelected(account)}>
              <span
                aria-hidden
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                  liability ? "bg-destructive/12 text-destructive" : isOnBudget(account) ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground"
                )}
              >
                <Landmark className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">{account.name}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge variant="neutral">{ACCOUNT_TYPE_META[account.type]?.label ?? account.type}</Badge>
                  <Badge variant={isOnBudget(account) ? "default" : "outline"}>
                    {isOnBudget(account) ? "w budżecie" : "śledzone"}
                  </Badge>
                </span>
              </span>
            </button>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <p className={cn("tnum text-lg font-bold", balance < 0 && "text-destructive")}>{formatCurrency(balance)}</p>
              <Button variant="outline" size="sm" onClick={() => openEdit(account)}>
                <Pencil className="h-4 w-4" />
                Edytuj
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openReconcile(shown, Number(shown.balance))}
              >
                Uzgodnij
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Usuń konto ${account.name}`}
                onClick={() => setDeleteOpen(account)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
          {bankBalance !== null && bankDiff !== null && (
            <div
              className={cn(
                "mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm",
                bankMismatch ? "bg-warning/10 text-foreground" : "bg-muted/60 text-muted-foreground"
              )}
              data-testid={`bank-balance-${account.id}`}
            >
              <span className="min-w-0">
                {bankMismatch ? (
                  <>
                    <strong>Bank: {formatCurrency(bankBalance)}</strong>
                    {" · "}
                    {bankDiff > 0 ? "w aplikacji brakuje" : "w aplikacji za dużo"}{" "}
                    <span className="tnum font-semibold">{formatCurrency(Math.abs(bankDiff))}</span>
                  </>
                ) : (
                  <>Zgodne z bankiem ({formatCurrency(bankBalance)})</>
                )}
                <span className="text-muted-foreground">
                  {" · "}
                  {BALANCE_TYPE_LABELS[account.bank_balance_type ?? ""] ?? "saldo"}
                  {account.bank_balance_at ? `, ${formatDateShort(todayIso(new Date(account.bank_balance_at)))}` : ""}
                </span>
              </span>
              {bankMismatch && (
                <Button size="sm" variant="secondary" onClick={() => openReconcile(shown, bankBalance)}>
                  Uzgodnij do banku
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Majątek"
        title="Konta"
        description="Salda kont w budżecie i śledzonych. Kliknij konto, żeby zobaczyć jego rejestr."
        actions={
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            Nowe konto
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Wartość netto"
          value={formatCurrency(wealth.netWorth)}
          tone="info"
          icon={Scale}
          valueClassName={wealth.netWorth < 0 ? "text-destructive" : undefined}
          hint={
            <Link href="/wealth" className="text-primary hover:underline">
              Zobacz majątek
            </Link>
          }
          help="Aktywa minus zobowiązania ze wszystkich kont — w budżecie i śledzonych."
        />
        <StatCard
          label="W budżecie"
          value={formatCurrency(onBudgetWealth.netWorth)}
          tone="primary"
          icon={PiggyBank}
          hint="To pieniądze, które rozdzielasz w kopertach."
          help="Konta w budżecie zasilają „Do rozdzielenia”. Karty kredytowe w budżecie obniżają tę kwotę o dług."
        />
        <StatCard
          label="Śledzone"
          value={formatCurrency(trackingWealth.netWorth)}
          tone="neutral"
          icon={Landmark}
          hint="Poza budżetem: inwestycje, mieszkanie, kredyty."
          help="Konta śledzone liczą się do wartości netto, ale nie do kopert — ich ruchy nie są wydatkami ani przychodami budżetu."
        />
      </div>

      {accountsBudgetCheck ? <AccountsBudgetCheckBanner check={accountsBudgetCheck} /> : null}

      {chartData.length > 0 && (
        <ChartCard
          title="Saldo budżetu w czasie"
          description="Łączne saldo kont w budżecie po każdym dniu z ruchem (ostatnie 30 dni z transakcjami)."
          table={{
            columns: [
              { key: "date", label: "Dzień" },
              { key: "balance", label: "Saldo", align: "right" },
            ],
            rows: chartData.map((row) => ({ date: row.date, balance: formatCurrency(row.balance) })),
          }}
        >
          <TrendChart
            data={chartData}
            labelKey="date"
            height={200}
            series={[{ key: "balance", name: "Saldo w budżecie", color: CHART_COLORS.balance, area: true }]}
          />
        </ChartCard>
      )}

      <div className="space-y-2">
        <h2 className="eyebrow">Konta w budżecie</h2>
        {accountsLoading && (
          <div className="space-y-2" role="status" aria-busy="true">
            {[0, 1].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-lg border bg-muted/40" />
            ))}
          </div>
        )}
        {!accountsLoading && (accounts?.length ?? 0) === 0 && (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            Nie masz jeszcze żadnych kont. Dodaj pierwsze konto powyżej albo przejdź przez{" "}
            <Link href="/setup" className="font-medium underline">
              kreator startu
            </Link>
            .
          </div>
        )}
        {onBudgetAccounts.map(renderAccount)}
        {trackingAccounts.length > 0 && (
          <>
            <h2 className="eyebrow pt-3">Konta śledzone</h2>
            {trackingAccounts.map(renderAccount)}
          </>
        )}
      </div>

      <Explainer title="Konta w budżecie a śledzone — jaka różnica?">
        <p>
          <strong>Konto w budżecie</strong> (rachunek, gotówka, karta) zasila „Do rozdzielenia”, a jego wydatki schodzą z
          kopert. <strong>Konto śledzone</strong> (inwestycje, mieszkanie, kredyt) liczy się tylko do wartości netto.
        </p>
        <p>
          <strong>Uzgodnij</strong> wpisuje saldo z wyciągu — różnica zapisuje się jako korekta. Edycja zmienia tylko nazwę,
          typ i to, czy konto liczy się w kopertach.
        </p>
      </Explainer>

      {selected && (
        <Card>
          <CardHeader>
            <CardTitle>Rejestr — {selected.name}</CardTitle>
          </CardHeader>
          <CardContent>
            <TransactionList accountId={selected.id} />
          </CardContent>
        </Card>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nowe konto</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Nazwa</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label>Typ</Label>
              <Select
                value={type}
                onValueChange={(value) => {
                  setType(value);
                  const meta = ACCOUNT_TYPE_META[value as keyof typeof ACCOUNT_TYPE_META];
                  if (meta) setOnBudget(meta.onBudget);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(ACCOUNT_TYPE_META).map(([value, meta]) => (
                    <SelectItem key={value} value={value}>
                      {meta.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Saldo początkowe</Label>
              <Input
                type="number"
                step="0.01"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                placeholder="0.00"
              />
              {isLiabilityType(type) ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Wpisz kwotę zadłużenia (dodatnią). Zapiszemy ją jako zobowiązanie.
                </p>
              ) : onBudget ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Trafi do „Do rozdzielenia”, potem przydzielasz je do kopert.
                </p>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">Poza budżetem — liczy się do majątku.</p>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={onBudget} onChange={(e) => setOnBudget(e.target.checked)} />
              Konto w budżecie (wyłącz dla inwestycji / śledzenia)
            </label>
            <Button
              className="w-full"
              onClick={() => createAccount.mutate()}
              disabled={!name || createAccount.isPending}
            >
              Utwórz
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!editOpen}
        onOpenChange={(open) => {
          if (!open) setEditOpen(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edytuj konto</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="edit-account-name">Nazwa</Label>
              <Input
                id="edit-account-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>
            <div>
              <Label>Typ</Label>
              <Select
                value={editType}
                onValueChange={(value) => {
                  setEditType(value);
                  const meta = ACCOUNT_TYPE_META[value as keyof typeof ACCOUNT_TYPE_META];
                  if (meta) setEditOnBudget(meta.onBudget);
                }}
              >
                <SelectTrigger aria-label="Typ konta">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(ACCOUNT_TYPE_META).map(([value, meta]) => (
                    <SelectItem key={value} value={value}>
                      {meta.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={editOnBudget}
                onChange={(e) => setEditOnBudget(e.target.checked)}
              />
              Konto w budżecie (wyłącz dla inwestycji / śledzenia)
            </label>
            <div>
              <Label htmlFor="edit-account-cards">Końcówki kart (ostatnie 4 cyfry)</Label>
              <Input
                id="edit-account-cards"
                value={editCards}
                onChange={(e) => setEditCards(e.target.value)}
                placeholder="np. 7118, 1234"
                inputMode="numeric"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Zasilenia innych kont tą kartą („Apple Pay Top-Up by *7118” na Revolucie) od razu stają się
                transferami z tego konta, nie przychodem. Aplikacja dopisuje końcówki sama, gdy sparuje
                zasilenie z obciążeniem karty.
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Saldo zmieniasz przez Uzgodnij. Tu tylko nazwa, typ, karty i czy konto liczy się w kopertach.
            </p>
            <Button
              className="w-full"
              onClick={() => updateAccount.mutate()}
              disabled={!editName.trim() || updateAccount.isPending}
            >
              {updateAccount.isPending ? "Zapisywanie…" : "Zapisz"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reconcileOpen} onOpenChange={() => setReconcileOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Uzgodnij saldo – {reconcileOpen?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Wpisz saldo z wyciągu. Różnica zostanie zapisana jako korekta „Korekta salda” z dzisiejszą datą — nie liczy
              się jako wydatek ani przychód.
            </p>
            {reconcileOpen?.bank_balance !== null && reconcileOpen?.bank_balance !== undefined && (
              <p className="text-sm">
                Saldo według banku z ostatniej synchronizacji: <strong>{formatCurrency(Number(reconcileOpen.bank_balance))}</strong>
                {" "}
                <button
                  type="button"
                  className="text-primary underline-offset-2 hover:underline"
                  onClick={() => setNewBalance(String(Number(reconcileOpen.bank_balance)))}
                >
                  wstaw
                </button>
              </p>
            )}
            <div>
              <Label>Saldo z wyciągu</Label>
              <Input
                type="number"
                step="0.01"
                value={newBalance}
                onChange={(e) => setNewBalance(e.target.value)}
              />
            </div>
            <Button
              className="w-full"
              onClick={() =>
                reconcileOpen &&
                reconcile.mutate({
                  account: reconcileOpen,
                  balance: parseFloat(newBalance) || 0,
                })
              }
            >
              Zapisz uzgodnienie
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteOpen} onOpenChange={() => setDeleteOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Usunąć konto – {deleteOpen?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {deleteIsQa ? "To wygląda na pozostałość po koncie testowym. " : ""}
              {deleteRelatedCount > 0
                ? `W rejestrze: ${formatTransactionCount(deleteRelatedCount)} tego konta. Usunięcie skasuje te transakcje, pary transferów i zaplanowane płatności.`
                : "Jeśli konto ma transakcje albo zaplanowane płatności, zostaną skasowane razem z nim (w tym pary transferów)."}{" "}
              Tej operacji nie da się cofnąć.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setDeleteOpen(null)}>
                Anuluj
              </Button>
              <Button
                variant="destructive"
                className="flex-1"
                disabled={!deleteOpen || deleteAccount.isPending}
                onClick={() => deleteOpen && deleteAccount.mutate(deleteOpen)}
              >
                {deleteAccount.isPending ? "Usuwanie…" : "Usuń konto"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
