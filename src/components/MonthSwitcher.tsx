"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getMonthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MonthSwitcherProps {
  year: number;
  month: number;
  onChange: (year: number, month: number) => void;
  allMonths?: boolean;
  onAllMonthsChange?: (allMonths: boolean) => void;
}

/** Kompaktowy przełącznik miesiąca w formie pigułki; obok opcjonalny przycisk „wszystkie miesiące”. */
export function MonthSwitcher({
  year,
  month,
  onChange,
  allMonths = false,
  onAllMonthsChange,
}: MonthSwitcherProps) {
  const goMonth = (delta: number) => {
    let m = month + delta;
    let y = year;
    if (m > 12) {
      m = 1;
      y += 1;
    } else if (m < 1) {
      m = 12;
      y -= 1;
    }
    onChange(y, m);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center rounded-full border bg-card shadow-card">
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 rounded-full"
          onClick={() => goMonth(-1)}
          aria-label="Poprzedni miesiąc"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <h2
          className={cn(
            "min-w-[11rem] text-center text-sm font-semibold",
            allMonths ? "text-muted-foreground" : "capitalize"
          )}
        >
          {allMonths ? "Wszystkie miesiące" : getMonthLabel(year, month)}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 rounded-full"
          onClick={() => goMonth(1)}
          aria-label="Następny miesiąc"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      {onAllMonthsChange ? (
        <Button
          type="button"
          size="sm"
          variant={allMonths ? "default" : "outline"}
          aria-pressed={allMonths}
          aria-label="Pokaż transakcje ze wszystkich miesięcy"
          className="rounded-full"
          onClick={() => onAllMonthsChange(!allMonths)}
        >
          {allMonths ? "Pokaż wybrany miesiąc" : "Pokaż wszystkie miesiące"}
        </Button>
      ) : null}
    </div>
  );
}
