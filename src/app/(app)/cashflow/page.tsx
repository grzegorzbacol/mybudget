"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { formatCurrency, formatDate, formatDateShort, getCurrentYearMonth, todayIso } from "@/lib/format";
import { polishPaymentsWarning } from "@/lib/payments-http";
import { cn } from "@/lib/utils";
import { isExpenseCategory, planFillEnvelopeGaps } from "@/lib/budget";
import type { ScheduledTransaction } from "@/lib/types";
import type { ScheduledInput } from "@/lib/validators";
import { useFamily } from "@/hooks/use-family";
import { useAllocateMany } from "@/hooks/use-budget";
import { useCashflowOverview } from "@/hooks/use-cashflow";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { StatusStrip } from "@/components/overview/StatusStrip";
import { SavingsStrip } from "@/components/overview/SavingsStrip";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import { Badge } from "@/components/ui/badge";
import {
  AXIS_PROPS,
  CHART_COLORS,
  ChartCard,
  ChartTooltip,
  GRID_PROPS,
  TrendChart,
  formatCompactPln,
} from "@/components/charts";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarDays, PiggyBank, TrendingDown, TrendingUp, Wallet } from "lucide-react";

const FREQ_LABEL: Record<ScheduledTransaction["frequency"], string> = {
  once: "Jednorazowo",
  weekly: "Co tydzień",
  biweekly: "Co 2 tygodnie",
  monthly: "Co miesiąc",
  yearly: "Co rok",
  custom: "Własna",
};

function rulePayload(
  kind: "expense" | "income" | "transfer",
  input: {
    accountId: string;
    toAccountId: string;
    categoryId: string;
    amount: string;
    payee: string;
    nextDate: string;
    endDate: string;
    frequency: ScheduledTransaction["frequency"];
  }
): ScheduledInput {
  const abs = Math.abs(parseFloat(input.amount) || 0);
  const signed = kind === "income" ? abs : -abs;
  return {
    account_id: input.accountId,
    transfer_account_id: kind === "transfer" ? input.toAccountId : null,
    category_id: kind === "expense" ? input.categoryId || null : null,
    amount: kind === "transfer" ? -abs : signed,
    payee: input.payee,
    next_date: input.nextDate,
    frequency: input.frequency,
    end_date: input.endDate || null,
  };
}

export default function CashflowPage() {
  const queryClient = useQueryClient();
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const allocateMany = useAllocateMany();
  const { year, month } = getCurrentYearMonth();
  const [days, setDays] = useState(60);
  const [bucket, setBucket] = useState<"week" | "month">("week");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [payee, setPayee] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<"expense" | "income" | "transfer">("expense");
  const [accountId, setAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [nextDate, setNextDate] = useState(todayIso());
  const [endDate, setEndDate] = useState("");
  const [frequency, setFrequency] = useState<ScheduledTransaction["frequency"]>("monthly");

  const { data, isPending, isError, error, refetch, isFetching } = useCashflowOverview(days, bucket);

  const { data: accounts } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: !!familyData?.family.id && formOpen,
    queryFn: async () => {
      const { data: rows } = await supabase.from("accounts").select("*").eq("family_id", familyData!.family.id);
      return rows ?? [];
    },
  });

  // Domyślne konto to pierwsze z listy, dopóki użytkownik nie wybierze innego.
  const effectiveAccountId = accountId || accounts?.[0]?.id || "";

  const { data: categories } = useQuery({
    queryKey: ["categories", familyData?.family.id],
    enabled: !!familyData?.family.id && formOpen,
    queryFn: async () => {
      const { data: rows } = await supabase
        .from("budget_categories")
        .select("*")
        .eq("family_id", familyData!.family.id)
        .order("sort_order");
      return rows ?? [];
    },
  });

  const resetForm = () => {
    setEditingId(null);
    setPayee("");
    setAmount("");
    setEndDate("");
    setKind("expense");
    setFrequency("monthly");
    setNextDate(todayIso());
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (rule: ScheduledTransaction) => {
    setEditingId(rule.id);
    setPayee(rule.payee);
    setAmount(String(Math.abs(Number(rule.amount))));
    setAccountId(rule.account_id);
    setToAccountId(rule.transfer_account_id ?? "");
    setCategoryId(rule.category_id ?? "");
    setNextDate(rule.next_date);
    setEndDate(rule.end_date ?? "");
    setFrequency(rule.frequency);
    setKind(rule.transfer_account_id ? "transfer" : Number(rule.amount) >= 0 ? "income" : "expense");
    setFormOpen(true);
  };

  const saveScheduled = useMutation({
    mutationFn: async (input: ScheduledInput) => {
      const res = await fetch(editingId ? `/api/scheduled/${editingId}` : "/api/scheduled", {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Błąd zapisu");
      return json;
    },
    onSuccess: () => {
      toast.success(editingId ? "Zapisano plan" : "Zaplanowano");
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      setFormOpen(false);
      resetForm();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd"),
  });

  const enterNow = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/scheduled/${id}`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Błąd wprowadzania");
      return json;
    },
    onSuccess: () => {
      toast.success("Wprowadzono transakcję");
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd"),
  });

  const removeScheduled = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/scheduled/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Nie udało się usunąć");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      toast.success("Usunięto plan");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Nie udało się usunąć"),
  });

  const cashflow = data?.cashflow;
  const budget = data?.budget;
  const gapPlan = budget
    ? planFillEnvelopeGaps(
        budget.groups.flatMap((group) => group.categories),
        budget.readyToAssign
      )
    : [];
  const gapTotal = gapPlan.reduce((sum, row) => sum + row.add, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Operacje"
        title="Przepływy"
        description="Wpływy vs wydatki, plan vs fakt i prognoza salda — czy wychodzisz na plus i kiedy może być ciasno."
        actions={
          <>
            <Select value={String(days)} onValueChange={(v) => setDays(parseInt(v, 10))}>
              <SelectTrigger className="w-[120px]" aria-label="Horyzont">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30">30 dni</SelectItem>
                <SelectItem value="60">60 dni</SelectItem>
                <SelectItem value="90">90 dni</SelectItem>
              </SelectContent>
            </Select>
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" />
              Zaplanuj
            </Button>
          </>
        }
      />

      <Explainer title="Jak to czytać?">
        <p>
          <strong>Koperty</strong> mówią, czy plan jest zasilony: każdy zaplanowany rachunek ma kopertę, a w niej powinna
          leżeć kwota na jego pokrycie. Poniżej widać, czy wychodzisz na plus i kiedy saldo w budżecie mogłoby spaść poniżej
          zera przy zaplanowanych ruchach.
        </p>
        <p>
          <strong>Plan</strong> to zaplanowane wypłaty i rachunki (jeszcze nie w rejestrze). <strong>Fakt</strong> to to, co
          już zostało zaksięgowane na kontach w budżecie. Transfery i konta śledzone nie liczą się do przepływów.
        </p>
        <p>
          Rachunki dzień po dniu, z oznaczaniem „opłacone”, są w widoku{" "}
          <Link href="/payments" className="text-primary underline">
            Płatności
          </Link>
          .
        </p>
      </Explainer>

      <StatusStrip overview={data} fetchWhenMissing={false} />
      {data?.budget ? <SavingsStrip budget={data.budget} /> : null}

      {data?.supervision &&
        (data.supervision.threatenedGoals?.length > 0 ||
          data.supervision.lowBalance ||
          (data.supervision.overspentEnvelopes?.length ?? 0) > 0) && (
          <Card className="border-warning/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-warning" />
                Alerty przed wypłatą
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {data.supervision.nextPayday ? (
                <p className="text-muted-foreground">Następna wypłata: {data.supervision.nextPayday}</p>
              ) : (
                <p className="text-muted-foreground">Brak zaplanowanego przychodu w horyzoncie — dodaj wynagrodzenie.</p>
              )}
              {data.supervision.lowBalance && (
                <p className="text-warning">
                  Niskie saldo: konta w budżecie nie pokrywają zaplanowanych wydatków do wypłaty.
                </p>
              )}
              {data.supervision.overspentEnvelopes?.map((row) => (
                <p key={row.id} className="text-destructive">
                  Koperta na minusie: {row.name} (−{formatCurrency(row.amount)})
                </p>
              ))}
              {data.supervision.threatenedGoals?.map((row) => (
                <div key={row.id} className="rounded border border-warning/40 px-3 py-2">
                  <p className="font-medium">Cel zagrożony: {row.name}</p>
                  <p className="text-xs text-muted-foreground">{row.reason}</p>
                </div>
              ))}
              <Button variant="outline" size="sm" asChild>
                <Link href="/savings">Otwórz oszczędności</Link>
              </Button>
            </CardContent>
          </Card>
        )}

      {isPending && !data && <p className="text-center text-muted-foreground">Ładowanie...</p>}

      {isError && !data && (
        <Card>
          <CardContent className="py-8 text-center text-sm">
            <p className="text-muted-foreground">
              {(error instanceof Error && polishPaymentsWarning(error.message)) ||
                "Nie udało się wczytać przepływów. Spróbuj ponownie za chwilę."}
            </p>
            <Button className="mt-4" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
              {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
            </Button>
          </CardContent>
        </Card>
      )}

      {data?.warning && (
        <Card className="border-warning/40">
          <CardContent className="py-3 text-sm text-warning">
            {data.warning}
          </CardContent>
        </Card>
      )}

      {!data && !isPending && !isError && (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            Nie udało się wczytać przepływów. Odśwież stronę albo wróć po zalogowaniu.
          </CardContent>
        </Card>
      )}

      {cashflow && budget && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Do rozdzielenia"
              value={formatCurrency(budget.readyToAssign)}
              tone={budget.readyToAssign < 0 ? "negative" : "primary"}
              icon={Wallet}
              hint="Pieniądze na kontach w budżecie bez przypisanej koperty."
              help="Gotówka w budżecie, która nie ma jeszcze zadania. Dodatnia: przydziel ją do kopert. Ujemna: przydzieliłeś więcej, niż masz na kontach."
              valueClassName={budget.readyToAssign < 0 ? "text-destructive" : undefined}
            />
            <StatCard
              label="Nadchodzące przychody"
              value={formatCurrency(cashflow.incomeUpcoming)}
              tone="positive"
              icon={TrendingUp}
              hint={`Zaplanowane wpływy w ciągu ${days} dni.`}
              help="Suma zaplanowanych wypłat i innych wpływów w wybranym horyzoncie. To plan, nie zaksięgowane pieniądze."
            />
            <StatCard
              label="Nadchodzące wydatki"
              value={formatCurrency(cashflow.expenseUpcoming)}
              tone="negative"
              icon={TrendingDown}
              hint={`Zaplanowane rachunki w ciągu ${days} dni.`}
              help="Suma zaplanowanych rachunków i opłat w wybranym horyzoncie. Pojawią się w rejestrze dopiero po wprowadzeniu."
            />
            <StatCard
              label="Niezasilone koperty"
              value={formatCurrency(cashflow.unfundedTotal)}
              tone={cashflow.unfundedTotal > 0 ? "warning" : "positive"}
              icon={PiggyBank}
              hint={cashflow.unfundedTotal > 0 ? "Tyle brakuje w kopertach na zaplanowane rachunki." : "Każdy zaplanowany rachunek ma pokrycie w kopercie."}
              help="Różnica między zaplanowanymi rachunkami a tym, co leży w ich kopertach. „Zasil braki” przenosi brakującą kwotę z Do rozdzielenia."
              valueClassName={cashflow.unfundedTotal > 0 ? "text-warning" : undefined}
            >
              {gapPlan.length > 0 && budget.readyToAssign > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 w-fit"
                  disabled={allocateMany.isPending}
                  onClick={() =>
                    allocateMany.mutate(
                      gapPlan.map((row) => ({
                        category_id: row.category_id,
                        year,
                        month,
                        allocated: row.allocated,
                      }))
                    )
                  }
                >
                  Zasil braki ({formatCurrency(gapTotal)})
                </Button>
              )}
            </StatCard>
          </div>

          {(cashflow.timeline?.length ?? 0) > 0 && (
            <ChartCard
              title={`Wpływy vs wydatki (${bucket === "month" ? "miesiąc" : "tydzień"})`}
              description="Słupki = faktyczne ruchy na kontach w budżecie. Linie = zaplanowane wypłaty i rachunki."
              help="Zielone słupki to zaksięgowane wpływy, czerwone — zaksięgowane wydatki. Przerywane linie pokazują plan w tym samym okresie, więc widać, czy fakt odbiega od planu."
              actions={
                <div className="flex gap-1 rounded-md bg-muted p-1 text-xs">
                  <button
                    type="button"
                    className={cn("rounded px-2 py-1", bucket === "week" && "bg-background shadow")}
                    onClick={() => setBucket("week")}
                  >
                    Tydzień
                  </button>
                  <button
                    type="button"
                    className={cn("rounded px-2 py-1", bucket === "month" && "bg-background shadow")}
                    onClick={() => setBucket("month")}
                  >
                    Miesiąc
                  </button>
                </div>
              }
              table={{
                columns: [
                  { key: "label", label: "Okres" },
                  { key: "actualIn", label: "Wpływy", align: "right" },
                  { key: "actualOut", label: "Wydatki", align: "right" },
                  { key: "plannedIn", label: "Plan wpływy", align: "right" },
                  { key: "plannedOut", label: "Plan wydatki", align: "right" },
                ],
                rows: cashflow.timeline.map((row) => ({
                  label: row.label,
                  actualIn: formatCurrency(row.actualIn),
                  actualOut: formatCurrency(row.actualOut),
                  plannedIn: formatCurrency(row.plannedIn),
                  plannedOut: formatCurrency(row.plannedOut),
                })),
              }}
            >
              <ResponsiveContainer width="100%" height={260}>
                <ComposedChart data={cashflow.timeline} barGap={3} barCategoryGap="28%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis dataKey="label" {...AXIS_PROPS} />
                  <YAxis {...AXIS_PROPS} tickFormatter={formatCompactPln} width={56} />
                  <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.6 }} content={<ChartTooltip />} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                  <Bar dataKey="actualIn" fill={CHART_COLORS.income} name="Wpływy" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="actualOut" fill={CHART_COLORS.expense} name="Wydatki" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  <Line type="monotone" dataKey="plannedIn" stroke={CHART_COLORS.income} strokeDasharray="5 4" strokeWidth={2} dot={false} name="Plan wpływy" isAnimationActive={false} />
                  <Line type="monotone" dataKey="plannedOut" stroke={CHART_COLORS.plan} strokeDasharray="5 4" strokeWidth={2} dot={false} name="Plan wydatki" isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </ChartCard>
          )}
          {data.supervision?.runway && data.supervision.runway.length > 0 && (
            <ChartCard
              title="Prognoza salda w budżecie"
              description={`Tempo wydatków: ${formatCurrency(data.supervision.spendPacePerDay)}/dzień (przy tym tempie miesiąc: ${formatCurrency(data.supervision.paceProjectedNet)}).`}
              help="Start: saldo kont w budżecie. Każdy zaplanowany wpływ lub wydatek przesuwa linię. Spadek poniżej zera to moment „kiedy ciasno”."
              table={{
                columns: [
                  { key: "date", label: "Data" },
                  { key: "payee", label: "Ruch" },
                  { key: "amount", label: "Kwota", align: "right" },
                  { key: "balance", label: "Saldo po", align: "right" },
                ],
                rows: data.supervision.runway.map((row) => ({
                  date: formatDateShort(row.date),
                  payee: row.payee,
                  amount: formatCurrency(row.amount),
                  balance: (
                    <span className={cn("font-semibold", row.balance < 0 && "text-destructive")}>{formatCurrency(row.balance)}</span>
                  ),
                })),
              }}
            >
              <TrendChart
                data={data.supervision.runway.map((row) => ({ label: formatDateShort(row.date), balance: row.balance, payee: row.payee }))}
                series={[{ key: "balance", name: "Saldo w budżecie", color: CHART_COLORS.balance, area: true }]}
                height={220}
              />
            </ChartCard>
          )}
          {cashflow.byCategory.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Czy plan jest zasilony?</CardTitle>
                <p className="text-xs text-muted-foreground">Koperta po kopercie: ile leży w środku, ile potrzeba na zaplanowane rachunki.</p>
              </CardHeader>
              <CardContent className="space-y-2">
                {cashflow.byCategory.map((row) => (
                  <div key={row.categoryId} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                    <div>
                      <p className="font-medium">{row.categoryName}</p>
                      <p className="tnum text-xs text-muted-foreground">
                        Dostępne {formatCurrency(row.available)} · plan {formatCurrency(row.upcoming)}
                      </p>
                    </div>
                    {row.funded ? (
                      <Badge variant="success">
                        <CheckCircle2 className="h-3 w-3" />
                        Zasilone
                      </Badge>
                    ) : (
                      <Badge variant="warning" className="tnum">
                        Brakuje {formatCurrency(row.shortfall)}
                      </Badge>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CalendarDays className="h-4 w-4 text-muted-foreground" />
                Kalendarz
                <Badge variant="neutral" className="tnum font-medium">
                  {formatDateShort(cashflow.from)} – {formatDateShort(cashflow.to)}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {cashflow.items.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Brak zaplanowanych transakcji. Dodaj wypłatę, czynsz i stałe opłaty, żeby zobaczyć czy budżet je pokrywa.
                </p>
              )}
              {cashflow.items.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{item.payee}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDateShort(item.date)}
                      {item.categoryName ? ` · ${item.categoryName}` : item.kind === "income" ? " · Do rozdzielenia" : ""}
                      {item.accountName ? ` · ${item.accountName}` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={cn(
                        "tnum font-semibold",
                        item.kind === "income"
                          ? "text-success"
                          : item.kind === "expense"
                            ? "text-foreground"
                            : "text-muted-foreground"
                      )}
                    >
                      {formatCurrency(item.amount)}
                    </p>
                    {item.kind === "expense" && (
                      <p className={cn("text-xs", item.funded ? "text-success" : "text-warning")}>
                        {item.funded ? "Zasilone" : `Brakuje ${formatCurrency(item.shortfall)}`}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle>Szablony cykliczne</CardTitle>
              <Button variant="outline" size="sm" asChild>
                <Link href="/payments">Otwórz Płatności</Link>
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {(data.scheduled ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">Nie masz jeszcze cyklicznych transakcji.</p>
              )}
              {(data.scheduled ?? []).map((rule) => (
                <div key={rule.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{rule.payee}</p>
                    <p className="tnum text-xs text-muted-foreground">
                      {FREQ_LABEL[rule.frequency]} · następna {formatDateShort(rule.next_date)}
                      {rule.end_date ? ` · do ${formatDate(rule.end_date)}` : ""} · {formatCurrency(Number(rule.amount))}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button size="sm" variant="outline" onClick={() => enterNow.mutate(rule.id)}>
                      Wprowadź
                    </Button>
                    <Button size="icon" variant="ghost" onClick={() => openEdit(rule)} aria-label="Edytuj">
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm(`Usunąć plan „${rule.payee}”? Tego nie można cofnąć.`)) {
                          removeScheduled.mutate(rule.id);
                        }
                      }}
                      aria-label="Usuń"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) resetForm();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Edytuj plan" : "Zaplanowana transakcja"}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              saveScheduled.mutate(
                rulePayload(kind, {
                  accountId: effectiveAccountId,
                  toAccountId,
                  categoryId,
                  amount,
                  payee,
                  nextDate,
                  endDate,
                  frequency,
                })
              );
            }}
          >
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              <button type="button" className={cn("rounded-md py-1.5 text-sm", kind === "expense" && "bg-background shadow")} onClick={() => setKind("expense")}>
                Wydatek
              </button>
              <button type="button" className={cn("rounded-md py-1.5 text-sm", kind === "income" && "bg-background shadow")} onClick={() => setKind("income")}>
                Przychód
              </button>
              <button type="button" className={cn("rounded-md py-1.5 text-sm", kind === "transfer" && "bg-background shadow")} onClick={() => setKind("transfer")}>
                Transfer
              </button>
            </div>
            <div>
              <Label>Nazwa</Label>
              <Input value={payee} onChange={(e) => setPayee(e.target.value)} required placeholder="np. Czynsz, Wynagrodzenie" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Kwota</Label>
                <Input type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </div>
              <div>
                <Label>Następna data</Label>
                <Input type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} required />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Cykliczność</Label>
                <Select value={frequency} onValueChange={(v) => setFrequency(v as ScheduledTransaction["frequency"])}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(FREQ_LABEL)
                      .filter(([value]) => value !== "custom")
                      .map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Koniec (opcjonalnie)</Label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
            </div>
            <div>
              <Label>Konto</Label>
              <Select value={effectiveAccountId} onValueChange={setAccountId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz" />
                </SelectTrigger>
                <SelectContent>
                  {accounts?.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {kind === "transfer" && (
              <div>
                <Label>Na konto</Label>
                <Select value={toAccountId} onValueChange={setToAccountId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Wybierz" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts?.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {kind === "expense" && (
              <div>
                <Label>Kategoria</Label>
                <Select value={categoryId} onValueChange={setCategoryId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Koperta" />
                  </SelectTrigger>
                  <SelectContent>
                    {(categories ?? []).filter(isExpenseCategory).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.icon} {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button className="w-full" disabled={saveScheduled.isPending || !effectiveAccountId || !payee}>
              Zapisz plan
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
