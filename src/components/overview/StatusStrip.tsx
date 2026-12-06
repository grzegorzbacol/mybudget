"use client";

import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useCashflowOverview } from "@/hooks/use-cashflow";
import type { CashflowOverview } from "@/lib/types";

function plusReason(input: {
  inTheBlack: boolean;
  unfundedTotal: number;
  projectedNet: number;
  readyToAssign: number;
  paceProjectedNet: number;
}) {
  if (input.unfundedTotal > 0.005) {
    return `Niezasilone koperty ${formatCurrency(input.unfundedTotal)}`;
  }
  if (input.readyToAssign < -0.005) {
    return `Do rozdzielenia na minusie (${formatCurrency(input.readyToAssign)})`;
  }
  if (input.projectedNet < -0.005) {
    return `Prognoza miesiąca ${formatCurrency(input.projectedNet)}`;
  }
  if (input.paceProjectedNet < -0.005) {
    return `Przy obecnym tempie: ${formatCurrency(input.paceProjectedNet)}`;
  }
  if (input.readyToAssign > 0.005) {
    return `Do rozdzielenia ${formatCurrency(input.readyToAssign)} — nadaj zadanie`;
  }
  return input.inTheBlack ? "Plan zasilony, miesiąc na plusie" : "Sprawdź przepływy";
}

export function StatusStrip({
  overview,
  fetchWhenMissing = true,
}: {
  overview?: CashflowOverview | null;
  fetchWhenMissing?: boolean;
}) {
  const fetched = useCashflowOverview(60, "week", true, fetchWhenMissing && !overview);
  const data = overview ?? fetched.data;

  if (!data?.supervision || !data.wealth) return null;
  if (data.degraded) {
    return (
      <Card className="border-amber-500/40">
        <CardContent className="py-3 text-sm text-amber-800 dark:text-amber-200">
          {data.warning || "Przepływy nie zdążyły się policzyć — nie pokazuję zer zamiast sald gospodarstwa."}
        </CardContent>
      </Card>
    );
  }
  const { supervision, wealth } = data;

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm text-muted-foreground">Wartość netto</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xl font-bold">{formatCurrency(wealth.netWorth)}</p>
          <p className="text-xs text-muted-foreground">
            Cały majątek · w budżecie {formatCurrency(wealth.onBudget.netWorth)} · śledzone{" "}
            {formatCurrency(wealth.tracking.netWorth)}
          </p>
          <Link href="/wealth" className="text-xs text-primary hover:underline">
            Majątek
          </Link>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm text-muted-foreground">Ten miesiąc (konta w budżecie)</CardTitle>
        </CardHeader>
        <CardContent>
          <p className={cn("text-xl font-bold", supervision.monthNet >= 0 ? "text-green-600" : "text-red-500")}>
            {formatCurrency(supervision.monthNet)}
          </p>
          <p className="text-xs text-muted-foreground">
            Wpływy {formatCurrency(supervision.actualIncome)} · wydatki {formatCurrency(supervision.actualSpending)}
          </p>
          <p className="text-xs text-muted-foreground">
            To nie jest saldo kont — tylko ruchy w tym miesiącu, bez transferów i kont śledzonych.
          </p>
          <p className="text-xs text-muted-foreground">
            Prognoza {formatCurrency(supervision.projectedNet)} · tempo {formatCurrency(supervision.spendPacePerDay)}/dzień
          </p>
        </CardContent>
      </Card>
      <Card className={supervision.inTheBlack ? "" : "border-amber-500/40"}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm text-muted-foreground">Czy wychodzę na plus?</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xl font-bold">{supervision.inTheBlack ? "Tak" : "Nie do końca"}</p>
          <p className="text-xs text-muted-foreground">{plusReason(supervision)}</p>
        </CardContent>
      </Card>
      <Card className={supervision.tightOn ? "border-amber-500/40" : ""}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm text-muted-foreground">Kiedy ciasno?</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xl font-bold">{supervision.tightOn ? formatDate(supervision.tightOn) : "W horyzoncie OK"}</p>
          <p className="text-xs text-muted-foreground">
            {supervision.tightOn
              ? `Saldo w budżecie spadłoby poniżej zera przy: ${supervision.tightPayee}`
              : "Zaplanowane wpływy pokrywają wypływy"}
          </p>
          <Link href="/cashflow" className="text-xs text-primary hover:underline">
            Cashflow / Przepływy
          </Link>
          {" · "}
          <Link href="/review" className="text-xs text-primary hover:underline">
            Przegląd
          </Link>
        </CardContent>
      </Card>
      {(supervision.threatenedGoals?.length ?? 0) > 0 && (
        <Card className="border-amber-500/40 sm:col-span-2 lg:col-span-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground">Cele zagrożone cashflowem</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {(supervision.threatenedGoals ?? []).slice(0, 3).map((goal) => (
              <p key={goal.id}>
                <span className="font-medium">{goal.name}</span>
                <span className="text-muted-foreground"> — {goal.reason}</span>
              </p>
            ))}
            <Link href="/savings" className="text-xs text-primary hover:underline">
              Oszczędności
            </Link>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
