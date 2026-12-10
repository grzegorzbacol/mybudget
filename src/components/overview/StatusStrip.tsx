"use client";

import Link from "next/link";
import { Scale, TrendingUp, CircleCheck, CalendarClock, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { StatCard } from "@/components/StatCard";
import { formatCurrency, formatDate } from "@/lib/format";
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

/** Cztery karty „jak stoi gospodarstwo”: wartość netto, ten miesiąc, czy na plus, kiedy ciasno. */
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
      <Card className="border-warning/40 bg-warning/5">
        <CardContent className="flex items-center gap-2 py-3 text-sm text-warning">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {data.warning || "Przepływy nie zdążyły się policzyć — nie pokazuję zer zamiast sald gospodarstwa."}
        </CardContent>
      </Card>
    );
  }
  const { supervision, wealth } = data;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Wartość netto"
          value={formatCurrency(wealth.netWorth)}
          tone="info"
          icon={Scale}
          help="Cały majątek: aktywa (konta, oszczędności, mieszkanie, auto) minus zobowiązania (karty, kredyty)."
          hint={
            <>
              W budżecie {formatCurrency(wealth.onBudget.netWorth)} · śledzone {formatCurrency(wealth.tracking.netWorth)} ·{" "}
              <Link href="/wealth" className="text-primary hover:underline">
                Wartość netto
              </Link>
            </>
          }
        />
        <StatCard
          label="Ten miesiąc"
          value={formatCurrency(supervision.monthNet)}
          valueClassName={supervision.monthNet >= 0 ? "text-success" : "text-destructive"}
          tone={supervision.monthNet >= 0 ? "positive" : "negative"}
          icon={TrendingUp}
          help="Wpływy minus wydatki na kontach w budżecie w tym miesiącu. To nie jest saldo kont — tylko ruchy, bez transferów i kont śledzonych."
          hint={
            <>
              Wpływy {formatCurrency(supervision.actualIncome)} · wydatki {formatCurrency(supervision.actualSpending)}
              <br />
              Prognoza {formatCurrency(supervision.projectedNet)} · tempo {formatCurrency(supervision.spendPacePerDay)}/dzień
            </>
          }
        />
        <StatCard
          label="Czy wychodzę na plus?"
          value={supervision.inTheBlack ? "Tak" : "Nie do końca"}
          tone={supervision.inTheBlack ? "positive" : "warning"}
          icon={CircleCheck}
          hint={plusReason(supervision)}
          help="Odpowiedź „Tak”, gdy koperty pokrywają zaplanowane rachunki, Do rozdzielenia nie jest na minusie i prognoza miesiąca jest dodatnia."
        />
        <StatCard
          label="Kiedy ciasno?"
          value={supervision.tightOn ? formatDate(supervision.tightOn) : "W horyzoncie OK"}
          tone={supervision.tightOn ? "warning" : "positive"}
          icon={CalendarClock}
          help="Symulacja: saldo kont w budżecie + zaplanowane wpływy − zaplanowane rachunki. Data, w której saldo spadłoby poniżej zera."
          hint={
            <>
              {supervision.tightOn ? `Saldo spadłoby poniżej zera przy: ${supervision.tightPayee}` : "Zaplanowane wpływy pokrywają wypływy"}
              {" · "}
              <Link href="/cashflow" className="text-primary hover:underline">
                Przepływy
              </Link>
            </>
          }
        />
      </div>
      {(supervision.threatenedGoals?.length ?? 0) > 0 && (
        <Card className="border-warning/40 bg-warning/5">
          <CardContent className="space-y-1 py-3 text-sm">
            <p className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-4 w-4 text-warning" />
              Cele zagrożone cashflowem
            </p>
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
