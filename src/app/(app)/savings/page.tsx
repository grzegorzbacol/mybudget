"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CalendarCheck, PiggyBank, Plus, Target, Trash2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import { AXIS_PROPS, CHART_COLORS, ChartTooltip, GRID_PROPS, RealizationBar, formatCompactPln, formatPercent } from "@/components/charts";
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
import { useAllocateBudget, useBudget, useMoveMoney } from "@/hooks/use-budget";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency, formatGoalsBehind, getCurrentYearMonth, getMonthLabel, todayIso } from "@/lib/format";
import { BALANCE_ADJUSTMENT_PAYEE, OPENING_MEMO, OPENING_PAYEE } from "@/lib/opening-balance";
import {
  contributionHistory,
  contributionThisMonth,
  emergencyFundMonths,
  goalMilestones,
  goalPercent,
  goalPriority,
  isBehindSchedule,
  isEmergencyGoal,
  remainingToGoal,
  savingsMonthEndHistory,
  savingsRate,
  sortGoalsForDashboard,
  suggestedForGoal,
  trimLeadingEmptySavingsMonths,
} from "@/lib/savings";
import { addMonths } from "@/lib/money";
import { whatIfGoal } from "@/lib/analytics";
import type { Account, BudgetAllocation, Goal, GoalType } from "@/lib/types";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const TYPE_LABEL: Record<GoalType, string> = {
  target_balance: "Cel kwotowy",
  monthly_contribution: "Stała wpłata",
  pay_off: "Spłata",
  emergency_fund: "Fundusz awaryjny",
};

const PRIORITY_LABEL: Record<number, string> = {
  1: "1 · najwyższy",
  2: "2 · wysoki",
  3: "3 · zwykły",
  4: "4 · niski",
  5: "5 · najniższy",
};

function formatSavingsDelta(delta: number): string {
  if (Math.abs(delta) < 0.005) return "bez zmiany";
  const formatted = formatCurrency(Math.abs(delta));
  return delta > 0 ? `+${formatted}` : `−${formatted}`;
}

function savingsChartLabel(year: number, month: number): string {
  const monthPart = new Intl.DateTimeFormat("pl-PL", { month: "short" })
    .format(new Date(year, month - 1, 1))
    .replace(".", "");
  return `${monthPart} ${String(year).slice(2)}`;
}

export default function SavingsPage() {
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const queryClient = useQueryClient();
  const { year, month } = getCurrentYearMonth();
  const { data: budget } = useBudget(year, month);
  const allocate = useAllocateBudget();
  const moveMoney = useMoveMoney();
  const [open, setOpen] = useState(false);
  const [contributeFor, setContributeFor] = useState<Goal | null>(null);
  const [contributeAmount, setContributeAmount] = useState("");
  const [source, setSource] = useState<"rta" | "category">("rta");
  const [fromCategory, setFromCategory] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [newEnvelope, setNewEnvelope] = useState("");
  const [targetAmount, setTargetAmount] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [goalType, setGoalType] = useState<GoalType>("target_balance");
  const [priority, setPriority] = useState("1");
  const [whatIfExtra, setWhatIfExtra] = useState("200");
  const [cashOpen, setCashOpen] = useState(false);
  const [cashTarget, setCashTarget] = useState("new");
  const [cashName, setCashName] = useState("Gotówka");
  const [cashAmount, setCashAmount] = useState("");
  const [deleteAccountOpen, setDeleteAccountOpen] = useState<Account | null>(null);

  const { data: goals, isLoading: goalsLoading, isError: goalsError } = useQuery({
    queryKey: ["goals", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("goals")
        .select("*, category:budget_categories(*)")
        .eq("family_id", familyData!.family.id);
      if (error) throw new Error(error.message);
      return (data ?? []) as Goal[];
    },
  });

  const goalIds = (goals ?? []).map((g) => g.category_id);

  const { data: allocations } = useQuery({
    queryKey: ["goal-allocations", familyData?.family.id, goalIds.join(",")],
    enabled: !!familyData?.family.id && goalIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase
        .from("budget_allocations")
        .select("category_id, year, month, allocated, moved")
        .eq("family_id", familyData!.family.id)
        .in("category_id", goalIds);
      return (data ?? []) as Pick<BudgetAllocation, "category_id" | "year" | "month" | "allocated" | "moved">[];
    },
  });

  const { data: savingsAccounts } = useQuery({
    queryKey: ["savings-accounts", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("accounts")
        .select("*")
        .eq("family_id", familyData!.family.id)
        .eq("type", "savings");
      return (data ?? []) as Account[];
    },
  });

  const savingsAccountIds = (savingsAccounts ?? []).map((account) => account.id);

  const { data: savingsLedger } = useQuery({
    queryKey: ["savings-account-ledger", familyData?.family.id, savingsAccountIds.join(","), year, month],
    enabled: !!familyData?.family.id && savingsAccountIds.length > 0,
    queryFn: async () => {
      const from = addMonths(year, month, -11);
      const start = `${from.year}-${String(from.month).padStart(2, "0")}-01`;
      const { data } = await supabase
        .from("transactions")
        .select("date, amount, account_id")
        .eq("family_id", familyData!.family.id)
        .in("account_id", savingsAccountIds)
        .gte("date", start);
      return (data ?? []) as Array<{ date: string; amount: number; account_id: string }>;
    },
  });

  const categories = useMemo(
    () => budget?.groups.flatMap((g) => g.categories) ?? [],
    [budget]
  );

  const createGoal = useMutation({
    mutationFn: async () => {
      let catId = categoryId;
      if (newEnvelope.trim()) {
        const res = await fetch("/api/categories", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_name: "Oszczędności",
            name: newEnvelope.trim(),
            icon: goalType === "pay_off" ? "💳" : goalType === "emergency_fund" ? "🛟" : "🎯",
          }),
        });
        const created = await res.json();
        if (!res.ok) throw new Error(created.error || "Nie udało się dodać koperty");
        catId = created.id;
      }
      if (!catId) throw new Error("Wybierz lub utwórz kopertę");
      const res = await fetch("/api/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category_id: catId,
          target_amount: parseFloat(targetAmount.replace(",", ".")),
          target_date: targetDate || null,
          type: goalType,
          priority: Number(priority) || 3,
        }),
      });
      const createdGoal = await res.json();
      if (!res.ok) throw new Error(createdGoal.error || "Nie udało się utworzyć celu");
    },
    onSuccess: () => {
      toast.success("Cel oszczędnościowy utworzony");
      queryClient.invalidateQueries({ queryKey: ["goals"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["categories"] });
      setOpen(false);
      setNewEnvelope("");
      setCategoryId("");
      setTargetAmount("");
      setTargetDate("");
      setPriority(goalType === "emergency_fund" ? "1" : "3");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd tworzenia celu"),
  });

  const deleteGoal = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("goals").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Usunięto cel");
      queryClient.invalidateQueries({ queryKey: ["goals"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Nie udało się usunąć celu"),
  });

  const openCashDialog = () => {
    setCashTarget(savingsAccounts?.[0]?.id ?? "new");
    setCashAmount("");
    setCashOpen(true);
  };

  const addCashSavings = useMutation({
    mutationFn: async () => {
      const amount = parseFloat(cashAmount.replace(",", ".")) || 0;
      if (amount <= 0) throw new Error("Podaj kwotę większą od zera");
      let accountId = cashTarget;
      let isNew = false;
      if (cashTarget === "new") {
        if (!cashName.trim()) throw new Error("Podaj nazwę konta");
        const res = await fetch("/api/accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: cashName.trim(), type: "savings" }),
        });
        const created = await res.json();
        if (!res.ok) {
          throw new Error(typeof created.error === "string" ? created.error : "Nie udało się utworzyć konta");
        }
        accountId = created.id;
        isNew = true;
      }
      const { error } = await supabase.from("transactions").insert({
        family_id: familyData!.family.id,
        account_id: accountId,
        amount,
        payee: isNew ? OPENING_PAYEE : BALANCE_ADJUSTMENT_PAYEE,
        memo: isNew ? OPENING_MEMO : "Dopisane oszczędności gotówkowe",
        date: todayIso(),
        source: "manual",
        cleared: true,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Oszczędności dopisane");
      queryClient.invalidateQueries({ queryKey: ["savings-accounts"] });
      queryClient.invalidateQueries({ queryKey: ["savings-account-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["wealth"] });
      setCashOpen(false);
      setCashAmount("");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Nie udało się dopisać oszczędności"),
  });

  const deleteSavingsAccount = useMutation({
    mutationFn: async (account: Account) => {
      const res = await fetch(`/api/accounts/${account.id}`, { method: "DELETE" });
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
    onSuccess: () => {
      toast.success("Konto usunięte");
      queryClient.invalidateQueries({ queryKey: ["savings-accounts"] });
      queryClient.invalidateQueries({ queryKey: ["savings-account-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["wealth"] });
      setDeleteAccountOpen(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd usuwania konta"),
  });

  const totalSaved = useMemo(
    () =>
      (goals ?? []).reduce((sum, goal) => {
        const row = categories.find((c) => c.category.id === goal.category_id);
        return sum + Math.max(0, row?.available ?? 0);
      }, 0),
    [goals, categories]
  );
  const totalTarget = useMemo(
    () => (goals ?? []).reduce((sum, goal) => sum + Number(goal.target_amount), 0),
    [goals]
  );
  const contributedThisMonth = useMemo(
    () =>
      (goals ?? []).reduce((sum, goal) => {
        const row = categories.find((c) => c.category.id === goal.category_id);
        return sum + contributionThisMonth({ available: row?.available ?? 0, assigned: row?.assigned ?? 0, moved: row?.moved ?? 0 });
      }, 0),
    [goals, categories]
  );
  const typicalSpend = Math.abs(budget?.totalActivity ?? 0);
  const behindCount = (goals ?? []).filter((goal) => {
    const row = categories.find((c) => c.category.id === goal.category_id);
    return isBehindSchedule(
      contributionThisMonth({ available: row?.available ?? 0, assigned: row?.assigned ?? 0, moved: row?.moved ?? 0 }),
      suggestedForGoal(goal, row?.available ?? 0, typicalSpend)
    );
  }).length;
  const history = contributionHistory(allocations ?? [], goalIds, year, month, 6);
  const monthEndSavings = useMemo(
    () =>
      trimLeadingEmptySavingsMonths(
        savingsMonthEndHistory(savingsAccounts ?? [], savingsLedger ?? [], year, month, 12)
      ),
    [savingsAccounts, savingsLedger, year, month]
  );
  const monthEndChart = useMemo(
    () =>
      monthEndSavings.map((point) => ({
        ...point,
        chartLabel: savingsChartLabel(point.year, point.month),
      })),
    [monthEndSavings]
  );
  const rate = savingsRate(budget?.incomeThisMonth ?? 0, contributedThisMonth);
  const recent = [...history].reverse().filter((p) => p.amount > 0).slice(0, 6);
  const primaryGoal = (goals ?? []).find((goal) => {
    const row = categories.find((c) => c.category.id === goal.category_id);
    return isBehindSchedule(
      contributionThisMonth({ available: row?.available ?? 0, assigned: row?.assigned ?? 0, moved: row?.moved ?? 0 }),
      suggestedForGoal(goal, row?.available ?? 0, typicalSpend)
    );
  }) ?? goals?.[0];
  const primaryRow = categories.find((c) => c.category.id === primaryGoal?.category_id);
  const whatIfRemaining = primaryGoal
    ? remainingToGoal(primaryRow?.available ?? 0, Number(primaryGoal.target_amount))
    : 0;
  const whatIfMonthly = primaryGoal ? suggestedForGoal(primaryGoal, primaryRow?.available ?? 0) : 0;
  const extraNum = parseFloat(whatIfExtra.replace(",", ".")) || 0;
  const whatIf = whatIfGoal(whatIfRemaining, whatIfMonthly, extraNum);
  const orderedGoals = sortGoalsForDashboard(
    (goals ?? []).map((goal) => {
      const row = categories.find((c) => c.category.id === goal.category_id);
      const contributed = contributionThisMonth({
        available: row?.available ?? 0,
        assigned: row?.assigned ?? 0,
        moved: row?.moved ?? 0,
      });
      const monthly = suggestedForGoal(goal, row?.available ?? 0, typicalSpend);
      return {
        ...goal,
        behind: isBehindSchedule(contributed, monthly),
        name: goal.category?.name ?? "",
      };
    })
  );

  const contribute = async () => {
    if (!contributeFor) return;
    const extra = parseFloat(contributeAmount.replace(",", ".")) || 0;
    if (extra <= 0) {
      toast.error("Podaj kwotę");
      return;
    }
    if (source === "category") {
      if (!fromCategory) {
        toast.error("Wybierz kopertę źródłową");
        return;
      }
      await moveMoney.mutateAsync({
        from_category_id: fromCategory,
        to_category_id: contributeFor.category_id,
        amount: extra,
        year,
        month,
      });
    } else {
      const row = categories.find((c) => c.category.id === contributeFor.category_id);
      await allocate.mutateAsync({
        category_id: contributeFor.category_id,
        year,
        month,
        allocated: (row?.assigned ?? 0) + extra,
      });
      toast.success("Przydzielono z Do rozdzielenia");
    }
    queryClient.invalidateQueries({ queryKey: ["goals"] });
    queryClient.invalidateQueries({ queryKey: ["goal-allocations"] });
    setContributeFor(null);
  };

  if (goalsLoading || !familyData) {
    return (
      <div className="space-y-5" role="status" aria-busy="true">
        <PageHeader eyebrow="Majątek" title="Oszczędności" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
        <div className="h-48 animate-pulse rounded-lg border bg-muted/40" />
      </div>
    );
  }

  if (goalsError) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Majątek" title="Oszczędności" />
        <div className="rounded-lg border border-destructive/40 p-4 text-sm">
          Nie udało się wczytać celów oszczędnościowych.{" "}
          <button
            className="font-medium underline"
            onClick={() => queryClient.invalidateQueries({ queryKey: ["goals"] })}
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
        title="Oszczędności"
        description="W ~5 minut: utwórz cel → wpłać z Do rozdzielenia → zobacz, czy jesteś na bieżąco."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" />
            Nowy cel
          </Button>
        }
      />

      <Explainer title="Jak działają cele?">
        <p>
          <strong>Cel</strong> to koperta z docelową kwotą (i opcjonalnie terminem). Pieniądze odkładasz, przydzielając je
          do tej koperty z <strong>Do rozdzielenia</strong> — saldo konta się nie zmienia, zmienia się tylko to, do czego
          pieniądze są „przypisane”.
        </p>
        <p>
          <strong>Sugerowana wpłata</strong> to kwota miesięczna potrzebna, żeby zdążyć na termin. <strong>Zaległość</strong>{" "}
          oznacza, że w tym miesiącu wpłaciłeś mniej. <strong>Fundusz awaryjny</strong> liczy, na ile miesięcy typowych
          wydatków wystarczy odłożona kwota.
        </p>
      </Explainer>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Odłożone"
          value={formatCurrency(totalSaved)}
          tone="primary"
          icon={PiggyBank}
          hint="Suma dostępnych środków w kopertach celów."
          help="To, co dziś leży w kopertach celów (dostępne). Nie liczy kont oszczędnościowych bez celu."
        />
        <StatCard
          label="Postęp"
          value={formatPercent(goalPercent(totalSaved, totalTarget))}
          tone="info"
          icon={Target}
          hint={`z ${formatCurrency(totalTarget)} łącznego celu`}
          help="Odłożone ÷ suma docelowych kwot wszystkich celów."
        >
          <RealizationBar percent={goalPercent(totalSaved, totalTarget)} showBadge={false} size="sm" className="mt-1" />
        </StatCard>
        <StatCard
          label="W tym miesiącu"
          value={formatCurrency(contributedThisMonth)}
          tone="positive"
          icon={CalendarCheck}
          hint={`Stopa oszczędności ${rate.toFixed(0)}% przychodu`}
          help="Wpłaty do kopert celów w bieżącym miesiącu (przydzielone + przeniesione) i jaka to część przychodu miesiąca."
        />
        <StatCard
          label="Do rozdzielenia"
          value={formatCurrency(budget?.readyToAssign ?? 0)}
          tone={behindCount > 0 ? "warning" : "neutral"}
          icon={Wallet}
          hint={behindCount > 0 ? `${formatGoalsBehind(behindCount)} z wpłatą` : "Cele na bieżąco"}
          help="Gotówka bez zadania — stąd wpłacasz na cele. Gdy cel zalega, tu widać, czy jest z czego dopłacić."
          valueClassName={behindCount > 0 ? "text-warning" : undefined}
        />
      </div>

      {(savingsAccounts?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Oszczędności na koniec miesiąca</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Wykres pokazuje, ile leżało na kontach oszczędnościowych na ostatni dzień miesiąca. Bieżący miesiąc — stan na
              dziś.
            </p>
            {monthEndChart.length > 0 && (
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={monthEndChart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="savingsMonthEndFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART_COLORS.income} stopOpacity={0.3} />
                      <stop offset="95%" stopColor={CHART_COLORS.income} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis dataKey="chartLabel" {...AXIS_PROPS} />
                  <YAxis {...AXIS_PROPS} width={56} domain={[0, "auto"]} tickFormatter={formatCompactPln} />
                  <Tooltip
                    cursor={{ stroke: CHART_COLORS.axis }}
                    content={
                      <ChartTooltip
                        labelFormatter={(_, payload) => {
                          const point = payload?.[0]?.payload as { year?: number; month?: number; current?: boolean } | undefined;
                          if (!point?.year || !point?.month) return "";
                          return `${getMonthLabel(point.year, point.month)}${point.current ? " · dziś" : ""}`;
                        }}
                      />
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="amount"
                    name="Na koniec miesiąca"
                    stroke={CHART_COLORS.income}
                    strokeWidth={2}
                    fill="url(#savingsMonthEndFill)"
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: "hsl(var(--card))" }}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
            <div className="space-y-2 text-sm">
              {[...monthEndSavings].reverse().map((point) => (
                <div key={point.key} className="tnum flex items-center justify-between rounded-md border px-3 py-2">
                  <span className="capitalize">
                    {getMonthLabel(point.year, point.month)}
                    {point.current ? " · dziś" : ""}
                  </span>
                  <span className="text-right">
                    <span className="font-medium">{formatCurrency(point.amount)}</span>
                    <span
                      className={cn(
                        "ml-2 text-xs",
                        point.delta > 0.005
                          ? "text-success"
                          : point.delta < -0.005
                            ? "text-destructive"
                            : "text-muted-foreground"
                      )}
                    >
                      {formatSavingsDelta(point.delta)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {primaryGoal && whatIfRemaining > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Co by było gdyby — {primaryGoal.category?.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Zostało {formatCurrency(whatIfRemaining)}. Teraz {formatCurrency(whatIfMonthly)}/mies. →{" "}
              {whatIf.currentMonths == null ? "bez tempa nie wiadomo kiedy" : `${whatIf.currentMonths} mies.`}
            </p>
            <div>
              <Label>Dodatkowa wpłata co miesiąc</Label>
              <Input
                type="number"
                min="0"
                step="50"
                value={whatIfExtra}
                onChange={(e) => setWhatIfExtra(e.target.value)}
              />
            </div>
            <p className="text-sm">
              Z dodatkową wpłatą {formatCurrency(extraNum)}:{" "}
              {whatIf.boostedMonths == null
                ? "nadal brak tempa"
                : `${whatIf.boostedMonths} mies. (szybciej o ${whatIf.savedMonths})`}
            </p>
          </CardContent>
        </Card>
      )}

      {history.some((p) => p.amount > 0) && (
        <Card>
          <CardHeader>
            <CardTitle>Wpłaty w czasie</CardTitle>
            <p className="text-xs text-muted-foreground">Ile co miesiąc trafiło do kopert celów.</p>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={history} barCategoryGap="30%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid {...GRID_PROPS} />
                <XAxis dataKey="label" {...AXIS_PROPS} />
                <YAxis {...AXIS_PROPS} width={56} tickFormatter={formatCompactPln} />
                <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.6 }} content={<ChartTooltip />} />
                <Bar dataKey="amount" fill={CHART_COLORS.income} name="Wpłata" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        {orderedGoals.map((goal) => {
          const row = categories.find((c) => c.category.id === goal.category_id);
          const available = row?.available ?? 0;
          const assigned = row?.assigned ?? 0;
          const moved = row?.moved ?? 0;
          const target = Number(goal.target_amount);
          const contributed = contributionThisMonth({ available, assigned, moved });
          const monthly = suggestedForGoal(goal, available, typicalSpend);
          const behind = isBehindSchedule(contributed, monthly);
          const remaining = remainingToGoal(available, target);
          const progress =
            goal.type === "monthly_contribution"
              ? goalPercent(contributed, target)
              : goalPercent(available, target);
          const monthsCovered = emergencyFundMonths(available, typicalSpend);
          const emergency = isEmergencyGoal(goal);
          const marks = goalMilestones(available, target);
          const onTrack = !behind && (monthly <= 0.005 || contributed + 0.005 >= monthly);

          return (
            <Card key={goal.id} className={cn(behind && "border-warning/40")}>
              <CardHeader className="pb-2">
                <CardTitle className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <PiggyBank className="h-4 w-4 text-primary" />
                    {goal.category?.icon} {goal.category?.name}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Badge variant="neutral">{TYPE_LABEL[goal.type]}</Badge>
                    <Badge variant="outline">priorytet {goalPriority(goal)}</Badge>
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="tnum">
                    {goal.type === "monthly_contribution"
                      ? `${formatCurrency(contributed)} / ${formatCurrency(target)} w tym miesiącu`
                      : `${formatCurrency(available)} / ${formatCurrency(target)}`}
                  </span>
                  <Badge variant={onTrack ? "success" : "warning"}>{onTrack ? "na bieżąco" : "zaległość"}</Badge>
                </div>
                <GoalProgress percent={progress} onTrack={onTrack} />
                {goal.type !== "monthly_contribution" && (
                  <div className="flex flex-wrap gap-2 text-xs">
                    {marks.map((mark) => (
                      <span
                        key={mark.pct}
                        className={cn(
                          "rounded-full border px-2 py-0.5",
                          mark.reached ? "border-success text-success" : "text-muted-foreground"
                        )}
                      >
                        {mark.pct}% {mark.reached ? "✓" : formatCurrency(mark.amount)}
                      </span>
                    ))}
                  </div>
                )}
                <div className="tnum flex flex-wrap gap-3 text-sm text-muted-foreground">
                  {goal.type !== "monthly_contribution" && <span>Zostało {formatCurrency(remaining)}</span>}
                  <span>Wpłata w tym miesiącu {formatCurrency(contributed)}</span>
                  {monthly > 0 && <span>Sugerowane {formatCurrency(monthly)}</span>}
                  {goal.target_date && (
                    <span>Do {new Date(goal.target_date).toLocaleDateString("pl-PL")}</span>
                  )}
                  {emergency && typicalSpend > 0 && (
                    <span>Fundusz: {monthsCovered.toFixed(1)} mies. wydatków</span>
                  )}
                </div>
                {behind && (
                  <p className="text-sm text-warning">
                    Żeby zdążyć, przydziel {formatCurrency(monthly)} w tym miesiącu (brakuje{" "}
                    {formatCurrency(monthly - contributed)}).
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      setContributeFor(goal);
                      setContributeAmount(monthly ? String(monthly) : "");
                      setSource("rta");
                      setFromCategory("");
                    }}
                  >
                    Wpłać
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Usuń cel"
                    onClick={() => {
                      if (window.confirm(`Usunąć cel „${goal.name}”? Tego nie można cofnąć.`)) {
                        deleteGoal.mutate(goal.id);
                      }
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
        {goals?.length === 0 && (
          <Card>
            <CardContent className="space-y-2 py-8 text-center text-muted-foreground">
              <p>Brak celów. W ~5 minut: utwórz fundusz albo wakacje, wpłać z Do rozdzielenia i zobacz status na bieżąco.</p>
              <Button onClick={() => setOpen(true)}>Nowy cel</Button>
            </CardContent>
          </Card>
        )}
      </div>

      {recent.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Ostatnie wpłaty</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {recent.map((point) => (
              <div key={point.key} className="tnum flex justify-between rounded-md border px-3 py-2">
                <span>{point.label}</span>
                <span className="font-medium">{formatCurrency(point.amount)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle>Konta oszczędnościowe</CardTitle>
          <Button size="sm" variant="outline" onClick={openCashDialog}>
            <Plus className="mr-1 h-4 w-4" />
            Dopisz gotówkę
          </Button>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {savingsAccounts?.map((account) => (
            <div key={account.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
              <span>{account.name}</span>
              <span className="flex items-center gap-1">
                <span className="font-medium">{formatCurrency(Number(account.balance))}</span>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Usuń konto ${account.name}`}
                  onClick={() => setDeleteAccountOpen(account)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </span>
            </div>
          ))}
          {(savingsAccounts?.length ?? 0) === 0 && (
            <p className="text-muted-foreground">
              Brak kont oszczędnościowych. Dopisz oszczędności gotówkowe, a utworzymy konto „Gotówka”.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Saldo konta to miejsce pieniędzy. Cel kopertowy mówi, na co są odłożone.
          </p>
        </CardContent>
      </Card>

      <Dialog open={!!deleteAccountOpen} onOpenChange={() => setDeleteAccountOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Usunąć konto – {deleteAccountOpen?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Saldo: {deleteAccountOpen ? formatCurrency(Number(deleteAccountOpen.balance)) : ""}. Jeśli konto ma
              transakcje albo zaplanowane płatności, zostaną skasowane razem z nim (w tym pary transferów). Tej
              operacji nie da się cofnąć.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setDeleteAccountOpen(null)}>
                Anuluj
              </Button>
              <Button
                variant="destructive"
                className="flex-1"
                disabled={!deleteAccountOpen || deleteSavingsAccount.isPending}
                onClick={() => deleteAccountOpen && deleteSavingsAccount.mutate(deleteAccountOpen)}
              >
                {deleteSavingsAccount.isPending ? "Usuwanie…" : "Usuń konto"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={cashOpen} onOpenChange={setCashOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dopisz oszczędności gotówkowe</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Zapisujemy gotówkę jako korektę salda — nie liczy się do wpływów ani wydatków.
            </p>
            <div>
              <Label>Dopisz do</Label>
              <Select value={cashTarget} onValueChange={setCashTarget}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {savingsAccounts?.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.name} ({formatCurrency(Number(account.balance))})
                    </SelectItem>
                  ))}
                  <SelectItem value="new">+ Nowe konto oszczędnościowe</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {cashTarget === "new" && (
              <div>
                <Label>Nazwa konta</Label>
                <Input
                  value={cashName}
                  onChange={(e) => setCashName(e.target.value)}
                  placeholder="np. Gotówka"
                />
              </div>
            )}
            <div>
              <Label>Kwota</Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
                placeholder="np. 500"
              />
            </div>
            <Button
              className="w-full"
              disabled={
                addCashSavings.isPending ||
                !(parseFloat(cashAmount.replace(",", ".")) > 0) ||
                (cashTarget === "new" && !cashName.trim())
              }
              onClick={() => addCashSavings.mutate()}
            >
              Dopisz
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nowy cel oszczędnościowy</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Rodzaj</Label>
              <Select
                value={goalType}
                onValueChange={(v) => {
                  const next = v as GoalType;
                  setGoalType(next);
                  if (next === "emergency_fund") {
                    setPriority("1");
                    if (!newEnvelope.trim() && !categoryId) setNewEnvelope("Fundusz awaryjny");
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="target_balance">Cel kwotowy (wakacje, auto)</SelectItem>
                  <SelectItem value="emergency_fund">Fundusz awaryjny</SelectItem>
                  <SelectItem value="monthly_contribution">Stała wpłata co miesiąc</SelectItem>
                  <SelectItem value="pay_off">Spłata</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Priorytet</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Nowa koperta</Label>
              <Input
                value={newEnvelope}
                onChange={(e) => {
                  setNewEnvelope(e.target.value);
                  if (e.target.value) setCategoryId("");
                }}
                placeholder="np. Fundusz awaryjny"
              />
            </div>
            <div>
              <Label>Albo istniejąca koperta</Label>
              <Select
                value={categoryId}
                onValueChange={(value) => {
                  setCategoryId(value);
                  setNewEnvelope("");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz kategorię" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c.category.id} value={c.category.id}>
                      {c.category.icon} {c.category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>{goalType === "monthly_contribution" ? "Kwota co miesiąc" : "Kwota docelowa"}</Label>
              <Input type="number" value={targetAmount} onChange={(e) => setTargetAmount(e.target.value)} />
              {(goalType === "target_balance" || goalType === "emergency_fund") && typicalSpend > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 px-0"
                  onClick={() => setTargetAmount(String(Math.round(typicalSpend * 3)))}
                >
                  Zaproponuj 3× wydatki ({formatCurrency(typicalSpend * 3)})
                </Button>
              )}
            </div>
            <div>
              <Label>Data docelowa (opcjonalnie)</Label>
              <Input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
            </div>
            <Button className="w-full" onClick={() => createGoal.mutate()} disabled={(!categoryId && !newEnvelope.trim()) || !targetAmount}>
              Utwórz cel
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!contributeFor} onOpenChange={() => setContributeFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Wpłata — {contributeFor?.category?.name}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Pieniądze dostają zadanie w kopercie. Konto się nie zmienia, chyba że zrobisz transfer w Transakcjach.
          </p>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm">
            <button
              type="button"
              className={cn("rounded-md py-1.5", source === "rta" && "bg-background shadow")}
              onClick={() => setSource("rta")}
            >
              Z Do rozdzielenia
            </button>
            <button
              type="button"
              className={cn("rounded-md py-1.5", source === "category" && "bg-background shadow")}
              onClick={() => setSource("category")}
            >
              Z innej koperty
            </button>
          </div>
          {source === "rta" ? (
            <p className="text-sm text-muted-foreground">
              Dostępne: {formatCurrency(budget?.readyToAssign ?? 0)}
            </p>
          ) : (
            <div>
              <Label>Z koperty</Label>
              <Select value={fromCategory} onValueChange={setFromCategory}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz" />
                </SelectTrigger>
                <SelectContent>
                  {categories
                    .filter((c) => c.category.id !== contributeFor?.category_id)
                    .map((c) => (
                      <SelectItem key={c.category.id} value={c.category.id}>
                        {c.category.icon} {c.category.name} ({formatCurrency(c.available)})
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <Input type="number" step="0.01" value={contributeAmount} onChange={(e) => setContributeAmount(e.target.value)} />
          <Button disabled={allocate.isPending || moveMoney.isPending || !contributeFor} onClick={contribute}>
            Zapisz wpłatę
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Pasek postępu celu: zielony gdy na bieżąco, bursztynowy gdy zaległość (nie „przekroczenie”, więc bez czerwieni). */
function GoalProgress({ percent, onTrack }: { percent: number; onTrack: boolean }) {
  const width = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(width)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full transition-[width]", onTrack ? "bg-success" : "bg-warning")} style={{ width: `${width}%` }} />
      </div>
      <span className="tnum w-11 text-right text-xs font-semibold text-muted-foreground">{formatPercent(percent)}</span>
    </div>
  );
}
