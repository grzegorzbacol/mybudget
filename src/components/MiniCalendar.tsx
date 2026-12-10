"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { daysInMonth } from "@/lib/money";
import { todayIso } from "@/lib/format";
import { MONTH_LONG } from "@/components/charts/chart-theme";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd"];

export interface CalendarDayMark {
  /** Był wydatek tego dnia. */
  spent?: boolean;
  /** Zaplanowana płatność (rachunek) tego dnia. */
  due?: boolean;
  /** Zaległa płatność. */
  overdue?: boolean;
}

/**
 * Kalendarz miesiąca jak na makiecie: dziś wyróżnione kółkiem, kropki pod dniami
 * z wydatkami (szare) i rachunkami (zielone / czerwone gdy zaległe).
 */
export function MiniCalendar({
  year,
  month,
  onChange,
  marks = {},
  onSelectDay,
  className,
}: {
  year: number;
  month: number;
  onChange: (year: number, month: number) => void;
  marks?: Record<number, CalendarDayMark>;
  onSelectDay?: (day: number) => void;
  className?: string;
}) {
  const today = todayIso();
  const [ty, tm, td] = today.split("-").map(Number);
  const count = daysInMonth(year, month);
  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7; // 0 = poniedziałek
  const cells: Array<number | null> = [...Array(firstWeekday).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);

  const go = (delta: number) => {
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
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => go(-1)} aria-label="Poprzedni miesiąc">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <p className="text-sm font-semibold">
          {MONTH_LONG[month - 1]} {year}
        </p>
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => go(1)} aria-label="Następny miesiąc">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid grid-cols-7 text-center text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {WEEKDAYS.map((day) => (
          <span key={day} className="py-1">
            {day}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-0.5 text-center text-sm">
        {cells.map((day, index) => {
          if (!day) return <span key={`empty-${index}`} />;
          const isToday = day === td && month === tm && year === ty;
          const mark = marks[day];
          const Cell = onSelectDay ? "button" : "span";
          return (
            <Cell
              key={day}
              type={onSelectDay ? "button" : undefined}
              onClick={onSelectDay ? () => onSelectDay(day) : undefined}
              aria-label={`${day} ${MONTH_LONG[month - 1]}${isToday ? " (dziś)" : ""}`}
              className={cn(
                "mx-auto flex h-8 w-8 flex-col items-center justify-center rounded-full leading-none tnum",
                isToday && "bg-primary font-bold text-primary-foreground shadow-sm shadow-primary/40",
                !isToday && onSelectDay && "hover:bg-muted"
              )}
            >
              <span>{day}</span>
              {mark && (mark.spent || mark.due || mark.overdue) ? (
                <span className="mt-0.5 flex gap-0.5" aria-hidden>
                  {mark.spent ? <span className={cn("h-1 w-1 rounded-full", isToday ? "bg-white/80" : "bg-muted-foreground/60")} /> : null}
                  {mark.overdue ? (
                    <span className="h-1 w-1 rounded-full bg-destructive" />
                  ) : mark.due ? (
                    <span className={cn("h-1 w-1 rounded-full", isToday ? "bg-white" : "bg-primary")} />
                  ) : null}
                </span>
              ) : (
                <span className="mt-0.5 h-1" aria-hidden />
              )}
            </Cell>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-primary" /> dziś
        </span>
        <span className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60" /> wydatek
        </span>
        <span className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-primary" /> rachunek
        </span>
        <span className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-destructive" /> zaległy
        </span>
      </div>
    </div>
  );
}
