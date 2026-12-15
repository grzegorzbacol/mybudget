"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarCheck, CalendarRange, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { MonthSwitcher } from "@/components/MonthSwitcher";
import { ReportsCharts } from "@/components/reports/ReportsCharts";
import { exportReportToPdf } from "@/lib/pdf-export";
import { getCurrentYearMonth } from "@/lib/format";
import { useMonthlyReport } from "@/hooks/use-reports";
import { cn } from "@/lib/utils";

export default function ReportsPage() {
  const { year: initYear, month: initMonth } = getCurrentYearMonth();
  const [year, setYear] = useState(initYear);
  const [month, setMonth] = useState(initMonth);

  const { data: report, isPending, isError, error, refetch, isFetching } = useMonthlyReport(year, month);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Przegląd"
        title="Raporty"
        description="Struktura wydatków, plan vs wykonanie, tempo i trend. Każdy wykres można przełączyć na tabelę."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/summary">
                <CalendarCheck className="h-4 w-4" />
                Podsumowanie
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/overview">
                <CalendarRange className="h-4 w-4" />
                Cały rok
              </Link>
            </Button>
            {report && (
              <Button variant="outline" onClick={() => exportReportToPdf(report)}>
                <Download className="h-4 w-4" />
                Eksport PDF
              </Button>
            )}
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

      {isPending && !report ? (
        <div className="space-y-4" role="status" aria-busy="true">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="h-28 animate-pulse rounded-xl border bg-card" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="h-72 animate-pulse rounded-xl border bg-card" />
            <div className="h-72 animate-pulse rounded-xl border bg-card" />
          </div>
          <p className="text-center text-sm text-muted-foreground">Ładowanie raportów…</p>
        </div>
      ) : null}

      {isError && !report ? (
        <Card>
          <CardContent className="py-8 text-center text-sm">
            <p className="font-medium">Nie udało się wczytać raportu</p>
            <p className="mt-1 text-muted-foreground">{error instanceof Error ? error.message : "Spróbuj ponownie."}</p>
            <Button className="mt-4" size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
              {isFetching ? "Wczytywanie…" : "Spróbuj ponownie"}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {report ? (
        <div className={cn("transition-opacity", isFetching && "opacity-70")}>
          <ReportsCharts report={report} />
        </div>
      ) : null}
    </div>
  );
}
