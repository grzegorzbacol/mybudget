"use client";

import { useState } from "react";
import { Table2, BarChart3 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { HelpTip } from "@/components/HelpTip";
import { cn } from "@/lib/utils";

export interface ChartTableColumn {
  key: string;
  label: string;
  align?: "left" | "right";
}

export interface ChartTable {
  columns: ChartTableColumn[];
  rows: Array<Record<string, React.ReactNode>>;
}

/**
 * Karta z wykresem: tytuł, opis, podpowiedź „?”, etykieta okresu i przełącznik
 * na widok tabeli (ten sam zestaw liczb bez kolorów — dla dostępności i druku).
 */
export function ChartCard({
  title,
  description,
  help,
  badge,
  table,
  actions,
  className,
  contentClassName,
  children,
  empty,
  isEmpty = false,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  help?: React.ReactNode;
  badge?: React.ReactNode;
  table?: ChartTable;
  actions?: React.ReactNode;
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
  /** Co pokazać, gdy brak danych. */
  empty?: React.ReactNode;
  isEmpty?: boolean;
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <Card className={cn("flex flex-col", className)}>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-1.5">
            <span className="truncate">{title}</span>
            {help ? <HelpTip>{help}</HelpTip> : null}
          </CardTitle>
          {description ? <CardDescription className="text-xs leading-relaxed">{description}</CardDescription> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          {badge ? <Badge variant="default">{badge}</Badge> : null}
          {table && !isEmpty ? (
            <button
              type="button"
              onClick={() => setShowTable((v) => !v)}
              aria-pressed={showTable}
              aria-label={showTable ? "Pokaż wykres" : "Pokaż jako tabelę"}
              title={showTable ? "Pokaż wykres" : "Pokaż jako tabelę"}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {showTable ? <BarChart3 className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
            </button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className={cn("flex-1", contentClassName)}>
        {isEmpty ? (
          <div className="flex h-full min-h-[160px] items-center justify-center rounded-lg border border-dashed px-4 text-center text-sm text-muted-foreground">
            {empty ?? "Brak danych w tym okresie."}
          </div>
        ) : showTable && table ? (
          <DataTable table={table} />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

export function DataTable({ table, className }: { table: ChartTable; className?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-lg border", className)}>
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-[11px] uppercase tracking-wide text-muted-foreground">
          <tr>
            {table.columns.map((col) => (
              <th key={col.key} className={cn("px-3 py-2 font-semibold", col.align === "right" ? "text-right" : "text-left")}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={index} className="border-t border-border/60">
              {table.columns.map((col) => (
                <td key={col.key} className={cn("px-3 py-1.5", col.align === "right" ? "tnum text-right" : "text-left")}>
                  {row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
