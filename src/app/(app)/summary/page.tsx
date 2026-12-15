"use client";

import { useState } from "react";
import Link from "next/link";
import { BarChart3, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { MonthSwitcher } from "@/components/MonthSwitcher";
import { MonthSummaryView } from "@/components/summary/MonthSummaryView";
import { getCurrentYearMonth } from "@/lib/format";
import { useMonthSummary } from "@/hooks/use-reports";
import { cn } from "@/lib/utils";

export default function SummaryPage() {
  const { year: initYear, month: initMonth } = getCurrentYearMonth();
  const [year, setYear] = useState(initYear);
  const [month, setMonth] = useState(initMonth);

  const { data: summary, isPending, isError, error, refetch, isFetching } = useMonthSummary(year, month);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Przegląd"
        title="Podsumowanie miesiąca"
        description="Faktyczne przychody i wydatki, podział na kategorie, porównanie z poprzednim miesiącem i najważniejsze wnioski."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/budget">
                <Wallet className="h-4 w-4" />
                Koperty
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/reports">
                <BarChart3 className="h-4 w-4" />
                Wykresy
              </Link>
            </Button>
          </>
        }
      />

      <MonthSwitcher
        year={year}
        month={month}
        onChange={(y, m) => {
          setYear(y);
          setMonth(m);
        }}
      />

      {isPending && !summary ? <SummarySkeleton /> : null}

      {isError && !summary ? (
        <Card>
          <CardContent className="py-8 text-center text-sm">
            <p className="font-medium">Nie udało się wczytać podsumowania</p>
            <p className="mt-1 text-muted-foreground">{error instanceof Error ? error.message : "Spróbuj ponownie."}</p>
            <Button className="mt-4" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
              {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {summary ? (
        <div className={cn("transition-opacity", isFetching && "opacity-70")}>
          <MonthSummaryView summary={summary} />
        </div>
      ) : null}
    </div>
  );
}

function SummarySkeleton() {
  return (
    <div className="space-y-5" role="status" aria-busy="true" aria-live="polite">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="h-56 animate-pulse rounded-xl border bg-card lg:col-span-2" />
        <div className="h-56 animate-pulse rounded-xl border bg-card" />
      </div>
      <div className="h-80 animate-pulse rounded-xl border bg-card" />
      <p className="text-center text-sm text-muted-foreground">Podsumowuję miesiąc…</p>
    </div>
  );
}
