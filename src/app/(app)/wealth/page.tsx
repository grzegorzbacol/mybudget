"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import { CHART_COLORS, ChartCard, DonutChart, TrendChart } from "@/components/charts";
import { Landmark, Scale, TrendingDown, TrendingUp } from "lucide-react";
import { formatDateShort } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCurrency, todayIso } from "@/lib/format";
import { accountsWithCreditTruth } from "@/lib/credit-cards";
import { ACCOUNT_TYPE_META, displayBalance, isLiabilityType, netWorthHistory, wealthLayers } from "@/lib/wealth";
import { isOnBudget } from "@/lib/budget";
import { useFamily } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import type { Account, Transaction } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { StatusStrip } from "@/components/overview/StatusStrip";

export default function WealthPage() {
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const queryClient = useQueryClient();
  const [editAccount, setEditAccount] = useState<Account | null>(null);
  const [newValue, setNewValue] = useState("");

  const {
    data: accounts,
    isLoading: accountsLoading,
    isError: accountsError,
  } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data, error } = await supabase.from("accounts").select("*").eq("family_id", familyData!.family.id);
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
        .select("date, amount, account_id, payee, transfer_id, transfer_account_id")
        .eq("family_id", familyData!.family.id)
        .order("date");
      return (data ?? []) as Pick<Transaction, "date" | "amount" | "account_id" | "payee" | "transfer_id" | "transfer_account_id">[];
    },
  });

  const truthfulAccounts = useMemo(
    () => accountsWithCreditTruth(accounts ?? [], transactions ?? []),
    [accounts, transactions]
  );
  const truthById = useMemo(
    () => new Map(truthfulAccounts.map((account) => [account.id, account])),
    [truthfulAccounts]
  );
  const totals = wealthLayers(truthfulAccounts);
  const history = netWorthHistory(accounts ?? [], transactions ?? []);
  const assets = (accounts ?? []).filter((a) => !isLiabilityType(a.type));
  const debts = (accounts ?? []).filter((a) => isLiabilityType(a.type));
  const assetsByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const account of truthfulAccounts) {
      if (isLiabilityType(account.type)) continue;
      const value = displayBalance(account);
      if (value <= 0) continue;
      const label = ACCOUNT_TYPE_META[account.type]?.label ?? account.type;
      map.set(label, (map.get(label) ?? 0) + value);
    }
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [truthfulAccounts]);

  const updateValue = useMutation({
    mutationFn: async ({ account, value }: { account: Account; value: number }) => {
      const current = Number(account.balance);
      const target = isLiabilityType(account.type) ? -Math.abs(value) : value;
      const diff = target - current;
      if (Math.abs(diff) < 0.005) return;
      const { error } = await supabase.from("transactions").insert({
        family_id: familyData!.family.id,
        account_id: account.id,
        amount: diff,
        payee: "Aktualizacja wartości",
        memo: "Korekta wartości majątku",
        date: todayIso(),
        source: "manual",
        cleared: true,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Zaktualizowano wartość");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      setEditAccount(null);
    },
    onError: () => toast.error("Nie udało się zapisać wartości"),
  });

  const renderRow = (account: Account, liability: boolean) => {
    const shown = truthById.get(account.id) ?? account;
    return (
    <button
      type="button"
      key={account.id}
      className="flex w-full justify-between rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-muted/40"
      onClick={() => {
        setEditAccount(shown);
        setNewValue(String(Math.abs(Number(shown.balance))));
      }}
    >
      <span>
        {account.name}
        <span className="ml-2 text-xs text-muted-foreground">
          {ACCOUNT_TYPE_META[account.type]?.label ?? account.type}
          {isOnBudget(account) ? " · w budżecie" : " · śledzone"}
        </span>
      </span>
      <span className={cn("tnum font-medium", liability && "text-destructive")}>
        {formatCurrency(Math.abs(displayBalance(shown)))}
      </span>
    </button>
    );
  };

  const section = (title: string, list: Account[], liability: boolean) => {
    const inBudget = list.filter(isOnBudget);
    const tracking = list.filter((account) => !isOnBudget(account));
    return (
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {list.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {liability
                ? "Karty, kredyty i pożyczki wpisujesz jako saldo zadłużenia."
                : "Dodaj konto, mieszkanie, auto albo inwestycje w Kontach."}
            </p>
          )}
          {inBudget.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">W budżecie</p>
              {inBudget.map((account) => renderRow(account, liability))}
            </div>
          )}
          {tracking.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">Śledzone (poza budżetem)</p>
              {tracking.map((account) => renderRow(account, liability))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  if (accountsLoading || !familyData) {
    return (
      <div className="space-y-5" role="status" aria-busy="true">
        <PageHeader eyebrow="Majątek" title="Wartość netto" />
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
        <div className="h-56 animate-pulse rounded-lg border bg-muted/40" />
      </div>
    );
  }

  if (accountsError) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Majątek" title="Wartość netto" />
        <div className="rounded-lg border border-destructive/40 p-4 text-sm">
          Nie udało się wczytać kont.{" "}
          <button
            className="font-medium underline"
            onClick={() => queryClient.invalidateQueries({ queryKey: ["accounts"] })}
          >
            Spróbuj ponownie
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Majątek"
        title="Wartość netto"
        description="Cały majątek = aktywa − zobowiązania. Konta w budżecie zasilają koperty; resztę (mieszkanie, auto, inwestycje, kredyty) śledzisz ręcznie."
        actions={
          <Button asChild variant="outline">
            <Link href="/accounts">
              <Landmark className="h-4 w-4" />
              Dodaj konto
            </Link>
          </Button>
        }
      />

      <Explainer title="Jak to czytać?">
        <p>
          <strong>Aktywa</strong> to wszystko, co masz: konta, gotówka, mieszkanie, auto, inwestycje.{" "}
          <strong>Zobowiązania</strong> to to, co jesteś winien: karty kredytowe, kredyty, hipoteka.{" "}
          <strong>Wartość netto</strong> = aktywa − zobowiązania.
        </p>
        <p>
          Konta <strong>w budżecie</strong> zasilają koperty i Do rozdzielenia. Konta <strong>śledzone</strong> są poza
          budżetem — liczą się tylko do majątku. Kliknij pozycję, żeby wpisać aktualną wartość; różnica zapisze się jako korekta.
        </p>
      </Explainer>

      <StatusStrip />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Wartość netto"
          value={formatCurrency(totals.netWorth)}
          tone={totals.netWorth >= 0 ? "info" : "negative"}
          icon={Scale}
          hint={`W budżecie ${formatCurrency(totals.onBudget.netWorth)} · śledzone ${formatCurrency(totals.tracking.netWorth)}`}
          help="Aktywa minus zobowiązania, łącznie konta w budżecie i śledzone. To cały majątek, nie tylko to, co jest w kopertach."
          valueClassName={totals.netWorth < 0 ? "text-destructive" : undefined}
        />
        <StatCard
          label="Aktywa"
          value={formatCurrency(totals.assets)}
          tone="positive"
          icon={TrendingUp}
          hint="Konta, gotówka, nieruchomości, pojazdy, inwestycje."
          help="Suma wartości wszystkiego, co posiadasz. Salda kart i kredytów nie wchodzą tutaj."
        />
        <StatCard
          label="Zobowiązania"
          value={formatCurrency(totals.liabilities)}
          tone={totals.liabilities > 0 ? "negative" : "neutral"}
          icon={TrendingDown}
          hint="Karty kredytowe, kredyty, hipoteki, pożyczki."
          help="Suma zadłużenia (kwota dodatnia). Spłata zmniejsza zobowiązania, a nie wydatki w kopertach."
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        {history.length > 0 && (
          <ChartCard
            className="lg:col-span-3"
            title="Wartość netto w czasie"
            description="Aktywa, zobowiązania i wartość netto — łącznie konta w budżecie i śledzone."
            help="Każdy punkt to stan po zaksięgowanych ruchach w danym miesiącu. Wartość netto rośnie, gdy aktywa rosną szybciej niż zobowiązania."
            table={{
              columns: [
                { key: "date", label: "Data" },
                { key: "assets", label: "Aktywa", align: "right" },
                { key: "liabilities", label: "Zobowiązania", align: "right" },
                { key: "netWorth", label: "Wartość netto", align: "right" },
              ],
              rows: history.map((row) => ({
                date: formatDateShort(row.date),
                assets: formatCurrency(row.assets),
                liabilities: formatCurrency(row.liabilities),
                netWorth: <span className="font-semibold">{formatCurrency(row.netWorth)}</span>,
              })),
            }}
          >
            <TrendChart
              data={history.map((row) => ({ ...row, label: formatDateShort(row.date) }))}
              series={[
                { key: "netWorth", name: "Wartość netto", color: CHART_COLORS.balance, area: true },
                { key: "assets", name: "Aktywa", color: CHART_COLORS.income },
                { key: "liabilities", name: "Zobowiązania", color: CHART_COLORS.expense },
              ]}
              height={240}
            />
          </ChartCard>
        )}
        {assetsByType.length > 0 && (
          <ChartCard
            className={history.length > 0 ? "lg:col-span-2" : "lg:col-span-5"}
            title="Struktura majątku"
            description="Aktywa według rodzaju konta."
            help="Jaka część majątku to gotówka na kontach, a jaka nieruchomości, pojazdy czy inwestycje. Zobowiązania nie są tu liczone."
            table={{
              columns: [
                { key: "name", label: "Rodzaj" },
                { key: "value", label: "Wartość", align: "right" },
              ],
              rows: assetsByType.map((row) => ({ name: row.name, value: formatCurrency(row.value) })),
            }}
          >
            <DonutChart data={assetsByType} centerLabel="aktywa" legend="below" height={190} />
          </ChartCard>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {section("Aktywa", assets, false)}
        {section("Zobowiązania", debts, true)}
      </div>

      {(accounts?.length ?? 0) === 0 && (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            Dodaj konto rozliczeniowe, mieszkanie, auto albo kredyt — wartość netto pojawi się tutaj.
          </CardContent>
        </Card>
      )}

      <Dialog open={!!editAccount} onOpenChange={() => setEditAccount(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Wartość — {editAccount?.name}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {editAccount && isLiabilityType(editAccount.type)
              ? "Wpisz aktualne zadłużenie (kwota dodatnia)."
              : "Wpisz aktualną wartość. Różnica zapisze się jako korekta."}
          </p>
          <div>
            <Label>Kwota (PLN)</Label>
            <Input type="number" step="0.01" value={newValue} onChange={(e) => setNewValue(e.target.value)} />
          </div>
          <Button
            className="w-full"
            disabled={!editAccount || updateValue.isPending}
            onClick={() =>
              editAccount &&
              updateValue.mutate({ account: editAccount, value: parseFloat(newValue.replace(",", ".")) || 0 })
            }
          >
            Zapisz
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
