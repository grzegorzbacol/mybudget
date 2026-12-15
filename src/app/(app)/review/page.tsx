"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Circle, Droplets, PiggyBank, Split } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusStrip } from "@/components/overview/StatusStrip";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Explainer } from "@/components/Explainer";
import { Badge } from "@/components/ui/badge";
import { ChartCard, DonutChart, formatPercent } from "@/components/charts";
import { useBudget } from "@/hooks/use-budget";
import { useCashflowOverview } from "@/hooks/use-cashflow";
import { useFamily } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency, getCurrentYearMonth } from "@/lib/format";
import {
  computeLeakage,
  goalPace,
  incomeDestination,
  spendingByGroup,
  weeklyRitual,
  whatIfGoal,
} from "@/lib/analytics";
import {
  contributionThisMonth,
  isBehindSchedule,
  remainingToGoal,
  suggestedForGoal,
} from "@/lib/savings";
import type { Goal, MonthlyReport } from "@/lib/types";
import { cn } from "@/lib/utils";

export default function ReviewPage() {
  const { year, month } = getCurrentYearMonth();
  const { data: budget, isLoading: budgetLoading } = useBudget(year, month);
  const { data: overview } = useCashflowOverview(60, "week");
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const [extra, setExtra] = useState("200");

  const { data: goals } = useQuery({
    queryKey: ["goals", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("goals")
        .select("*, category:budget_categories(*)")
        .eq("family_id", familyData!.family.id);
      return (data ?? []) as Goal[];
    },
  });

  const { data: report } = useQuery<MonthlyReport>({
    queryKey: ["reports", year, month],
    queryFn: async () => {
      const res = await fetch(`/api/reports/monthly?year=${year}&month=${month}`);
      if (!res.ok) throw new Error("Błąd raportu");
      return res.json();
    },
  });

  const rows = budget?.groups.flatMap((g) => g.categories) ?? [];
  const behindGoals = (goals ?? []).filter((goal) => {
    const row = rows.find((r) => r.category.id === goal.category_id);
    return isBehindSchedule(
      contributionThisMonth({
        available: row?.available ?? 0,
        assigned: row?.assigned ?? 0,
        moved: row?.moved ?? 0,
      }),
      suggestedForGoal(goal, row?.available ?? 0)
    );
  });
  const primaryGoal = behindGoals[0] ?? goals?.[0];
  const primaryRow = rows.find((r) => r.category.id === primaryGoal?.category_id);
  const remaining = primaryGoal ? remainingToGoal(primaryRow?.available ?? 0, Number(primaryGoal.target_amount)) : 0;
  const monthly = primaryGoal ? suggestedForGoal(primaryGoal, primaryRow?.available ?? 0) : 0;
  const extraNum = parseFloat(extra.replace(",", ".")) || 0;
  const whatIf = whatIfGoal(remaining, monthly, extraNum);
  const paces = (goals ?? []).map((goal) => {
    const row = rows.find((r) => r.category.id === goal.category_id);
    const left = remainingToGoal(row?.available ?? 0, Number(goal.target_amount));
    const suggested = suggestedForGoal(goal, row?.available ?? 0);
    return {
      id: goal.id,
      name: goal.category?.name ?? "Cel",
      ...goalPace(left, suggested, goal.target_date),
    };
  });

  const leak = computeLeakage({
    uncategorizedCount: budget?.uncategorizedCount ?? 0,
    rows,
  });
  const saved = (goals ?? []).reduce((sum, goal) => {
    const row = rows.find((r) => r.category.id === goal.category_id);
    return sum + contributionThisMonth({
      available: row?.available ?? 0,
      assigned: row?.assigned ?? 0,
      moved: row?.moved ?? 0,
    });
  }, 0);
  const spent = Math.abs(budget?.totalActivity ?? 0);
  const flow = incomeDestination(budget?.incomeThisMonth ?? 0, saved, spent);
  const tree = spendingByGroup(
    (report?.byCategory ?? []).map((c) => ({ groupName: c.groupName, spent: c.spent, color: c.color }))
  );
  const ritual = weeklyRitual({
    readyToAssign: budget?.readyToAssign ?? 0,
    uncategorizedCount: budget?.uncategorizedCount ?? 0,
    unfundedTotal: overview?.cashflow.unfundedTotal ?? 0,
    behindGoals: behindGoals.length,
    tightOn: overview?.supervision.tightOn ?? null,
    year,
    month,
  });
  const doneCount = ritual.filter((item) => item.done).length;

  const weekKey = useMemo(() => {
    const now = new Date();
    const start = new Date(now);
    start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    return start.toISOString().slice(0, 10);
  }, []);
  const storageKey = `ritual-${weekKey}`;
  // Ręczne odhaczenia z localStorage; na serwerze pusto (strona i tak pokazuje wtedy szkielet).
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    if (typeof window === "undefined") return {};
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const toggleManual = (id: string, autoDone: boolean) => {
    if (autoDone) return;
    const next = { ...checked, [id]: !checked[id] };
    setChecked(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  };

  if (budgetLoading || !familyData) {
    return (
      <div className="space-y-5" role="status" aria-busy="true">
        <PageHeader eyebrow="Przegląd" title="Przegląd tygodnia" />
        <div className="h-24 animate-pulse rounded-lg border bg-muted/40" />
        <div className="h-48 animate-pulse rounded-lg border bg-muted/40" />
        <div className="h-48 animate-pulse rounded-lg border bg-muted/40" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Przegląd"
        title="Przegląd tygodnia"
        description="Rytuał tygodnia i analityka oszczędzania: stopa oszczędności, wycieki, tempo celów i „co by było gdyby”."
      />

      <Explainer title="Jak to czytać?">
        <p>
          <strong>Rytuał tygodnia</strong> to krótka lista rzeczy do sprawdzenia raz w tygodniu. Część odhacza się sama
          (gdy np. nie ma transakcji bez kategorii), resztę zaznaczasz ręcznie — stan trzyma się do końca tygodnia.
        </p>
        <p>
          <strong>Stopa oszczędności</strong> to część przychodu z tego miesiąca, która trafiła do kopert celów.{" "}
          <strong>Wycieki</strong> to przekroczone koperty i wydatki bez kategorii — pieniądze, które „uciekły” z planu.
        </p>
        <p>
          <strong>Tempo celów</strong> porównuje obecne wpłaty z tym, czego potrzeba, żeby zdążyć na termin celu.
        </p>
      </Explainer>

      <StatusStrip overview={overview} fetchWhenMissing={false} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Rytuał tygodnia
            <Badge variant={doneCount === ritual.length ? "success" : "neutral"} className="tnum">
              {doneCount}/{ritual.length}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {ritual.map((item) => {
            const done = item.done || Boolean(checked[item.id]);
            return (
              <div key={item.id} className="flex items-start gap-3 rounded-md border px-3 py-2">
                <button
                  type="button"
                  className="mt-0.5"
                  onClick={() => toggleManual(item.id, item.done)}
                  aria-label={item.label}
                >
                  {done ? (
                    <CheckCircle2 className="h-5 w-5 text-success" />
                  ) : (
                    <Circle className="h-5 w-5 text-muted-foreground" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <p className={cn("font-medium", done && "text-muted-foreground")}>{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.detail}</p>
                </div>
                <Button variant="ghost" size="sm" asChild>
                  <Link href={item.href}>Otwórz</Link>
                </Button>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Stopa oszczędności"
          value={formatPercent(flow.savingsRate)}
          tone="primary"
          icon={PiggyBank}
          hint={`${formatCurrency(flow.saved)} z ${formatCurrency(flow.income)} przychodu w miesiącu (koperty celów, nie cały majątek).`}
          help="Ile procent przychodu z tego miesiąca trafiło do kopert celów oszczędnościowych. Liczy wpłaty do kopert, nie stan całego majątku."
        />
        <StatCard
          label="Wycieki"
          value={formatCurrency(leak.overspentTotal)}
          tone={leak.overspentTotal > 0 || leak.uncategorizedCount > 0 ? "warning" : "positive"}
          icon={Droplets}
          hint={
            leak.overspentTotal > 0 || leak.uncategorizedCount > 0
              ? `Przekroczenia kopert${leak.uncategorizedCount > 0 ? ` · ${leak.uncategorizedCount} bez kategorii` : ""}`
              : "Żadna koperta nie jest na minusie, wszystko ma kategorię."
          }
          help="Suma kwot, o które koperty zeszły poniżej zera, plus liczba transakcji bez kategorii. To wydatki poza planem."
          valueClassName={leak.overspentTotal > 0 ? "text-warning" : undefined}
        />
        <StatCard
          label="Gdzie idzie przychód"
          value={formatCurrency(flow.income)}
          tone="info"
          icon={Split}
          help="Podział przychodu z tego miesiąca: ile poszło do kopert celów, ile wydano z kopert, a ile jeszcze nie ma zadania."
        >
          <ul className="tnum mt-1 space-y-0.5 text-xs">
            <li className="flex justify-between gap-2">
              <span className="text-muted-foreground">Oszczędności</span>
              <span className="font-medium text-success">{formatCurrency(flow.saved)}</span>
            </li>
            <li className="flex justify-between gap-2">
              <span className="text-muted-foreground">Wydatki w kopertach</span>
              <span className="font-medium">{formatCurrency(flow.spent)}</span>
            </li>
            <li className="flex justify-between gap-2">
              <span className="text-muted-foreground">Reszta</span>
              <span className="font-medium">{formatCurrency(flow.leftover)}</span>
            </li>
          </ul>
        </StatCard>
      </div>

      {primaryGoal && remaining > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Co by było gdyby — {primaryGoal.category?.name}</CardTitle>
            <p className="text-xs text-muted-foreground">Sprawdź, o ile szybciej osiągniesz cel, dokładając stałą kwotę co miesiąc.</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Zostało {formatCurrency(remaining)}. Teraz {formatCurrency(monthly)}/mies. →{" "}
              {whatIf.currentMonths == null ? "bez tempa nie wiadomo kiedy" : `${whatIf.currentMonths} mies.`}
            </p>
            <div>
              <Label>Dodatkowa wpłata co miesiąc</Label>
              <Input type="number" min="0" step="50" value={extra} onChange={(e) => setExtra(e.target.value)} />
            </div>
            <p className="text-sm">
              Z dodatkową wpłatą {formatCurrency(extraNum)}:{" "}
              {whatIf.boostedMonths == null
                ? "nadal brak tempa"
                : `${whatIf.boostedMonths} mies. (szybciej o ${whatIf.savedMonths})`}
            </p>
            <Button variant="outline" asChild>
              <Link href="/savings">Wpłać na cel</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {paces.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Tempo celów</CardTitle>
            <p className="text-xs text-muted-foreground">Czy przy obecnych wpłatach zdążysz na termin każdego celu.</p>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {paces.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                <div>
                  <p className="font-medium">{row.name}</p>
                  <p className="tnum text-xs text-muted-foreground">
                    {row.monthsNeeded == null
                      ? "Brak tempa wpłat"
                      : row.monthsNeeded === 0
                        ? "Cel osiągnięty"
                        : `${row.monthsNeeded} mies. przy obecnym tempie`}
                    {row.monthsLeft != null ? ` · deadline za ${row.monthsLeft} mies.` : ""}
                  </p>
                </div>
                <Badge variant={row.onTrack ? "success" : "warning"}>{row.onTrack ? "Na bieżąco" : "Zaległość"}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {tree.length > 0 && (
        <ChartCard
          title="Wydatki według grup"
          description="Udział grup kopert w wydatkach tego miesiąca."
          help="Każdy wycinek to jedna grupa kopert (np. Mieszkanie, Jedzenie). Procent liczony od sumy wydatków miesiąca."
          table={{
            columns: [
              { key: "name", label: "Grupa" },
              { key: "value", label: "Kwota", align: "right" },
            ],
            rows: tree.map((row) => ({ name: row.name, value: formatCurrency(row.size) })),
          }}
        >
          <DonutChart data={tree.map((row) => ({ name: row.name, value: row.size }))} centerLabel="wydatki" height={220} />
        </ChartCard>
      )}

      {leak.overspentEnvelopes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" />
              Koperty na minusie
            </CardTitle>
            <p className="text-xs text-muted-foreground">Przenieś środki z innej koperty albo z Do rozdzielenia, żeby wyzerować minus.</p>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {leak.overspentEnvelopes.map((row) => (
              <div key={row.id} className="flex justify-between rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
                <span className="font-medium">{row.name}</span>
                <span className="tnum font-semibold text-destructive">−{formatCurrency(row.amount)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
