"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { PiggyBank, ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useFamily } from "@/hooks/use-family";
import { useBudget } from "@/hooks/use-budget";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency, formatGoalsBehind, getCurrentYearMonth } from "@/lib/format";
import { contributionThisMonth, goalPercent, isBehindSchedule, suggestedForGoal } from "@/lib/savings";
import { envelopeRowsFromBudget } from "@/lib/budget";
import type { BudgetMonthData, Goal } from "@/lib/types";
import { cn } from "@/lib/utils";

export function SavingsStrip({ budget }: { budget?: BudgetMonthData | null }) {
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const { year, month } = getCurrentYearMonth();
  const fetched = useBudget(year, month, !budget);
  const budgetData = budget ?? fetched.data;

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

  if (!goals?.length || !budgetData) return null;

  const rows = envelopeRowsFromBudget(budgetData);
  const saved = goals.reduce((sum, goal) => {
    const row = rows.find((r) => r.category.id === goal.category_id);
    return sum + Math.max(0, row?.available ?? 0);
  }, 0);
  const target = goals.reduce((sum, goal) => sum + Number(goal.target_amount), 0);
  const percent = goalPercent(saved, target);
  const behind = goals.filter((goal) => {
    const row = rows.find((r) => r.category.id === goal.category_id);
    const suggested = suggestedForGoal(goal, row?.available ?? 0);
    const contributed = contributionThisMonth({
      available: row?.available ?? 0,
      assigned: row?.assigned ?? 0,
      moved: row?.moved ?? 0,
    });
    return isBehindSchedule(contributed, suggested);
  }).length;

  return (
    <Card className={cn(behind > 0 && "border-warning/40")}>
      <CardContent className="flex flex-wrap items-center gap-4 py-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary">
          <PiggyBank className="h-4 w-4" />
        </span>
        <div className="min-w-[160px] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">Cele oszczędnościowe</p>
            <Badge variant={behind > 0 ? "warning" : "success"}>{behind > 0 ? formatGoalsBehind(behind) : "na bieżąco"}</Badge>
          </div>
          <p className="tnum text-xs text-muted-foreground">
            {formatCurrency(saved)} z {formatCurrency(target)} · {percent.toFixed(0)} % · stan kopert celów
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.min(100, percent)}%` }} />
          </div>
        </div>
        <Link href="/savings" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          Cele i postęp
          <ChevronRight className="h-4 w-4" />
        </Link>
      </CardContent>
    </Card>
  );
}
